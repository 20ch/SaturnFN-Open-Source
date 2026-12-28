'use strict';
const crypto = require('node:crypto');

// The social side of the SaturnFN server (architecture §6): friends, presence and parties, in the Epic formats the
// 13.40 client already speaks (friends v1, party v1 and its v0 notifications, names checked in the Mac binary).
// The lobby on each Mac forwards the game's requests here (/epic/...) and turns the events of /v1/events into XMPP.

const NS = 'Fortnite';
const PARTY_NOTIFICATION = type => `com.epicgames.social.party.notification.v0.${type}`;
const FRIEND = 'com.epicgames.friends.core.apiobjects.Friend', FRIEND_REMOVAL = 'com.epicgames.friends.core.apiobjects.FriendRemoval';
const ID = '[a-f0-9]{32}';
const MAX_PARTY_SIZE = 16, INVITE_TTL_SECONDS = 14400, PING_TTL_SECONDS = 3600;
const MAX_META_KEYS = 256, MAX_META_BYTES = 64 * 1024;
const CONFIG_KEYS = ['type', 'joinability', 'discoverability', 'sub_type', 'max_size', 'invite_ttl', 'join_confirmation', 'intention_ttl'];
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** An error in Epic's format, which the game reads by its errorCode. */
class EpicError extends Error {
  constructor(status, code, message, messageVars = [], service = 'party') {
    super(message); Object.assign(this, { status, code, messageVars, service });
  }
  body() {
    return { errorCode: `errors.com.epicgames.${this.code}`, errorMessage: this.message, messageVars: this.messageVars,
      numericErrorCode: this.status, originatingService: this.service, intent: 'prod' };
  }
}
const partyError = (status, code, message, vars) => new EpicError(status, `social.party.${code}`, message, vars, 'party');
const friendError = (status, code, message, vars) => new EpicError(status, `friends.${code}`, message, vars, 'friends');
const notFound = () => new EpicError(404, 'common.not_found', 'Route inconnue.', [], 'social');
const forbidden = () => new EpicError(403, 'common.authentication.authentication_failed', 'Ce compte ne peut pas agir pour un autre.', [], 'social');

/** Party and member meta: string keys, JSON-ready values, bounded. Returns the removed keys. */
function applyMeta(target, change) {
  const removed = Array.isArray(change?.delete) ? change.delete.filter(key => typeof key === 'string' && key.length <= 128) : [];
  const update = isObject(change?.update) ? change.update : {};
  for (const key of removed) delete target[key];
  for (const [key, value] of Object.entries(update)) if (key.length <= 128 && ['string', 'number', 'boolean'].includes(typeof value)) target[key] = value;
  if (Object.keys(target).length > MAX_META_KEYS || Buffer.byteLength(JSON.stringify(target)) > MAX_META_BYTES)
    throw partyError(400, 'invalid_meta', 'Données de groupe trop grandes.');
  return removed;
}
const cleanMeta = value => { const meta = {}; applyMeta(meta, { update: isObject(value) ? value : {} }); return meta; };
const updatedMeta = change => cleanMeta(change?.update);
function cleanConfig(value) {
  const config = {};
  for (const key of CONFIG_KEYS) if (isObject(value) && ['string', 'number', 'boolean'].includes(typeof value[key])) config[key] = value[key];
  if (config.max_size !== undefined) config.max_size = Math.min(MAX_PARTY_SIZE, Math.max(1, Number.parseInt(config.max_size, 10) || MAX_PARTY_SIZE));
  return config;
}

function createSocial({ store, clock = Date.now, offlineGraceMs = 60000 } = {}) {
  const streams = new Map(), presences = new Map(), parties = new Map(), memberOf = new Map(), pings = new Map(), offlineTimers = new Map();
  const now = () => new Date(clock()).toISOString();
  const emit = (accountId, event) => { for (const send of streams.get(accountId) ?? []) send(event); };
  const notify = (accountId, body) => emit(accountId, { type: 'message', body: JSON.stringify(body) });
  const online = accountId => (streams.get(accountId)?.size ?? 0) > 0;
  const displayName = accountId => store.accountsByIds([accountId])[0]?.displayName ?? '';
  const friendIds = accountId => store.friendships(accountId).friends.map(friend => friend.accountId);

  // ---- presence: what each friend sees in the game's friend list
  const presenceEvent = accountId => {
    const presence = presences.get(accountId);
    return { type: 'presence', from: accountId, resource: presence?.resource ?? '', available: Boolean(presence?.available && online(accountId)),
      status: presence?.status ?? '', show: presence?.show ?? '' };
  };
  function setPresence(accountId, input) {
    presences.set(accountId, { available: input?.available !== false, status: typeof input?.status === 'string' ? input.status.slice(0, 16384) : '',
      show: ['away', 'chat', 'dnd', 'xa'].includes(input?.show) ? input.show : '', resource: typeof input?.resource === 'string' ? input.resource.slice(0, 256) : '' });
    for (const friend of friendIds(accountId)) emit(friend, presenceEvent(accountId));
    announce(accountId);
  }
  /** The presence of each friend online now. */
  const onlineFriends = accountId => friendIds(accountId).filter(friend => online(friend) && presences.get(friend)?.available).map(presenceEvent);
  /** Offline for friends. A game that quits ends its stream without an unavailable presence, so the server says it. */
  function goOffline(accountId) {
    const presence = presences.get(accountId);
    if (!presence?.available) return;
    presence.available = false;
    for (const friend of friendIds(accountId)) emit(friend, presenceEvent(accountId));
    announce(accountId);
  }

  // ---- the launcher's friends list (GET /v1/friends): who plays, who only has the launcher open
  const launchers = new Map(), shown = new Map();
  const OFFLINE = JSON.stringify({ state: 'offline', activity: '' });
  /** The game's presence status is JSON ({"Status": "…", "bIsPlaying": …}); anything else reads as an empty status. */
  function gameActivity(status) {
    let parsed = null;
    try { parsed = JSON.parse(status); } catch { /* not the game's JSON */ }
    const text = typeof parsed?.Status === 'string' ? parsed.Status.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    return { playing: parsed?.bIsPlaying === true, text };
  }
  /** 'playing' (in a match), 'game' (Fortnite open), 'launcher' (only the launcher open) or 'offline', and the game's own status line. */
  function friendState(accountId) {
    const presence = presences.get(accountId);
    if (online(accountId) && presence?.available) {
      const activity = gameActivity(presence.status);
      return { state: activity.playing ? 'playing' : 'game', activity: activity.text };
    }
    return { state: launchers.has(accountId) ? 'launcher' : 'offline', activity: '' };
  }
  /** How many accounts are in a match, in the game's lobby, or only in the launcher right now (the public counters, GET /v1/stats). */
  function activityCounts() {
    const counts = { playing: 0, game: 0, launcher: 0 };
    for (const accountId of new Set([...streams.keys(), ...launchers.keys()])) {
      const { state } = friendState(accountId);
      if (state in counts) counts[state]++;
    }
    return counts;
  }
  const tellLauncher = accountId => { for (const send of launchers.get(accountId) ?? []) send({ type: 'friends' }); };
  /** The friends' launchers reload their list when what they show about this account changes, never for the rest of the presence. */
  function announce(accountId) {
    const key = JSON.stringify(friendState(accountId));
    if ((shown.get(accountId) ?? OFFLINE) === key) return;
    if (key === OFFLINE) shown.delete(accountId); else shown.set(accountId, key);
    // With no launcher listening, the friends list need not be read.
    if (launchers.size) for (const friend of friendIds(accountId)) tellLauncher(friend);
  }
  /** One /v1/launcher/events stream: the account counts as in the launcher, and the stream hears about its friends. Returns its close. */
  function connectLauncher(accountId, send) {
    let set = launchers.get(accountId);
    if (!set) launchers.set(accountId, set = new Set());
    set.add(send);
    announce(accountId);
    return () => {
      set.delete(send);
      if (!set.size && launchers.get(accountId) === set) launchers.delete(accountId);
      announce(accountId);
    };
  }
  /** Friends with what they are doing and the outfit they last equipped in the game (their icon in the launcher), then the
   *  requests both ways, with their pseudos only: a stranger's locker stays theirs until they are friends. */
  function launcherFriends(accountId) {
    const all = store.friendships(accountId), ids = [...all.friends, ...all.incoming, ...all.outgoing].map(entry => entry.accountId), names = new Map();
    // accountsByIds reads at most 100 accounts at a time.
    for (let start = 0; start < ids.length; start += 100)
      for (const account of store.accountsByIds(ids.slice(start, start + 100))) names.set(account.accountId, account.displayName);
    const outfits = store.equippedCharacters(all.friends.map(entry => entry.accountId));
    const person = entry => ({ accountId: entry.accountId, displayName: names.get(entry.accountId) ?? '', since: entry.created });
    return { friends: all.friends.map(entry => ({ ...person(entry), ...friendState(entry.accountId), character: outfits.get(entry.accountId) ?? null })),
      incoming: all.incoming.map(person), outgoing: all.outgoing.map(person) };
  }
  /** The account equipped another outfit in the game: its friends' launchers reload their list to show it. */
  function outfitChanged(accountId) {
    if (launchers.size) for (const friend of friendIds(accountId)) tellLauncher(friend);
  }

  // ---- the launcher's Discord presence (GET /v1/me/presence): what the account's own game is doing, from its presence and party
  /** A meta value by its key without the type suffix the game adds (Default:Location_s is read as Default:Location). */
  const metaValue = (meta, name) => {
    const key = Object.keys(meta ?? {}).find(entry => entry.replace(/_[A-Za-z]$/, '') === name);
    return key === undefined ? undefined : meta[key];
  };
  /** The playlist the captain picked: Default:PlaylistData_j holds {"PlaylistData":{"playlistName":"Playlist_DefaultDuo",…}}. */
  function partyPlaylist(meta) {
    let data = null;
    try { data = JSON.parse(String(metaValue(meta, 'Default:PlaylistData') ?? '')); } catch { /* absent or not JSON */ }
    const name = data?.PlaylistData?.playlistName ?? data?.playlistName;
    return typeof name === 'string' && /^Playlist_[A-Za-z0-9_]{1,64}$/.test(name) ? name : null;
  }
  /** The game's state, its party (size and playlist) and, in a match, the players left and the start the game wrote in its member meta. */
  function selfActivity(accountId) {
    const { state } = friendState(accountId);
    const party = partyOf(accountId), member = party ? memberIn(party, accountId) : null;
    const left = Number(metaValue(member?.meta, 'Default:NumAthenaPlayersLeft')), started = metaValue(member?.meta, 'Default:UtcTimeStartedMatchAthena');
    return {
      game: state === 'playing' ? 'playing' : state === 'game' ? 'lobby' : 'offline',
      // The party's id lets a player join it: Discord only gets a digest that groups the members' presences.
      party: party ? { key: crypto.createHash('sha256').update(`saturnfn-party:${party.id}`).digest('hex').slice(0, 32), size: party.members.length,
        playlist: partyPlaylist(party.meta) } : null,
      match: metaValue(member?.meta, 'Default:Location') === 'InGame' ? {
        playersLeft: Number.isInteger(left) && left > 0 && left <= 100 ? left : null,
        startedAt: typeof started === 'string' && Number.isFinite(Date.parse(started)) ? new Date(started).toISOString() : null } : null,
    };
  }

  /** One stream of the account's game (XMPP) or of a Mac's lobby (/v1/events). Returns its close function. With `friends: false`
   *  the caller sends the friends' presence itself, once its client can read it (xmpp.js). */
  function connect(accountId, send, { friends = true } = {}) {
    let set = streams.get(accountId);
    if (!set) streams.set(accountId, set = new Set());
    set.add(send);
    clearTimeout(offlineTimers.get(accountId)); offlineTimers.delete(accountId);
    send({ type: 'hello', at: now() });
    // The friends already online, so a lobby that reconnects repairs what it missed.
    if (friends) for (const event of onlineFriends(accountId)) send(event);
    return () => {
      set.delete(send);
      if (set.size) return;
      streams.delete(accountId);
      // Friends see the player leave at once; the party keeps their place for offlineGraceMs, in case the game reconnects.
      goOffline(accountId);
      const timer = setTimeout(() => expire(accountId), offlineGraceMs);
      timer.unref?.();
      offlineTimers.set(accountId, timer);
    };
  }
  /** Gone for good (no stream for offlineGraceMs): offline for friends, out of the party, pings dropped. */
  function expire(accountId) {
    if (online(accountId)) return;
    clearTimeout(offlineTimers.get(accountId)); offlineTimers.delete(accountId);
    goOffline(accountId);
    const party = partyOf(accountId);
    if (party) removeMember(party, accountId, 'MEMBER_EXPIRED');
    pings.delete(accountId);
    for (const map of pings.values()) map.delete(accountId);
  }

  /** A direct XMPP message between friends or party members (the game's own peer messages). */
  function relay(from, to, resource, body) {
    if (typeof body !== 'string' || body.length > 65536) throw partyError(400, 'invalid_message', 'Message invalide.');
    const sameParty = memberOf.get(from) && memberOf.get(from) === memberOf.get(to);
    if (!sameParty && !store.areFriends(from, to)) throw forbidden();
    emit(to, { type: 'chat', from, resource: typeof resource === 'string' ? resource.slice(0, 256) : '', body });
  }

  // ---- friends (friends v1 formats)
  const friendItem = entry => ({ accountId: entry.accountId, groups: [], mutual: 0, alias: '', note: '', favorite: false, created: entry.created });
  const requestItem = entry => ({ accountId: entry.accountId, mutual: 0, favorite: false, created: entry.created });
  const settings = { acceptInvites: 'public', mutualPrivacy: 'ALL' };
  function summary(accountId) {
    const all = store.friendships(accountId);
    return { friends: all.friends.map(friendItem), incoming: all.incoming.map(requestItem), outgoing: all.outgoing.map(requestItem),
      suggested: [], blocklist: [], settings };
  }
  const friendNotice = (to, about, status, direction) =>
    notify(to, { payload: { accountId: about, status, direction, created: now(), favorite: false }, type: FRIEND, timestamp: now() });
  function storeCall(run) {
    try { return run(); } catch (error) {
      const map = { duplicate_friendship: [409, 'duplicate_friendship'], friend_request_already_sent: [409, 'friend_request_already_sent'],
        friendship_not_found: [404, 'friendship_not_found'], cannot_friend_self: [400, 'invalid_friendship'], unknown_account: [404, 'friendship_not_found'] };
      if (map[error.code]) throw friendError(map[error.code][0], map[error.code][1], error.message);
      throw error;
    }
  }
  function addFriend(accountId, other) {
    const result = storeCall(() => store.requestFriend(accountId, other));
    tellLauncher(accountId); tellLauncher(other);
    if (result === 'requested') { friendNotice(other, accountId, 'PENDING', 'INBOUND'); friendNotice(accountId, other, 'PENDING', 'OUTBOUND'); return result; }
    // `other` asked first: for them the friendship is outbound, for this account inbound.
    friendNotice(other, accountId, 'ACCEPTED', 'OUTBOUND'); friendNotice(accountId, other, 'ACCEPTED', 'INBOUND');
    if (online(other)) emit(accountId, presenceEvent(other));
    if (online(accountId)) emit(other, presenceEvent(accountId));
    return result;
  }
  function removeFriend(accountId, other) {
    const kind = storeCall(() => store.removeFriend(accountId, other));
    tellLauncher(accountId); tellLauncher(other);
    const reason = kind === 'friend' ? 'DELETED' : kind === 'incoming' ? 'REJECTED' : 'ABORTED';
    for (const [to, about] of [[other, accountId], [accountId, other]]) {
      notify(to, { payload: { accountId: about, reason }, type: FRIEND_REMOVAL, timestamp: now() });
      if (kind === 'friend') emit(to, { type: 'presence', from: about, resource: '', available: false, status: '', show: '' });
    }
  }

  // ---- parties (party v1, notifications v0)
  const partyOf = accountId => parties.get(memberOf.get(accountId)) ?? null;
  const findParty = partyId => {
    const party = parties.get(partyId);
    if (!party) throw partyError(404, 'party_not_found', `Le groupe ${partyId} n’existe pas.`, [partyId]);
    return party;
  };
  const memberIn = (party, accountId) => party.members.find(member => member.account_id === accountId);
  const captainOf = party => party.members.find(member => member.role === 'CAPTAIN');
  const broadcast = (party, body) => { for (const member of party.members) notify(member.account_id, body); };
  const notice = (party, type, fields) => ({ sent: now(), type: PARTY_NOTIFICATION(type), ns: NS, party_id: party.id, revision: party.revision, ...fields });
  const newConnection = connection => {
    const time = now();
    return { id: String(connection?.id ?? '').slice(0, 256), connected_at: time, updated_at: time, yield_leadership: Boolean(connection?.yield_leadership), meta: cleanMeta(connection?.meta) };
  };
  const livePings = accountId => {
    const map = pings.get(accountId);
    if (map) for (const [pinger, entry] of map) if (Date.parse(entry.expires_at) <= clock()) map.delete(pinger);
    return map ?? new Map();
  };
  /** A revision older than the server's is a conflict: the game rereads the party and retries. */
  const checkRevision = (given, current, partyId) => {
    if (Number.isInteger(given) && given < current) throw partyError(409, 'stale_revision', 'Révision dépassée : relis le groupe.', [partyId, String(current)]);
  };
  const canSee = (party, accountId) => Boolean(memberIn(party, accountId) || party.invites.some(entry => entry.sent_to === accountId) ||
    party.members.some(member => livePings(accountId).has(member.account_id) || store.areFriends(member.account_id, accountId)));

  function createParty(accountId, body) {
    const current = partyOf(accountId);
    if (current) removeMember(current, accountId, 'MEMBER_LEFT');
    const time = now(), party = { id: crypto.randomBytes(16).toString('hex'), created_at: time, updated_at: time,
      config: { type: 'DEFAULT', joinability: 'OPEN', discoverability: 'ALL', sub_type: 'default', max_size: MAX_PARTY_SIZE,
        invite_ttl: INVITE_TTL_SECONDS, join_confirmation: false, intention_ttl: 60, ...cleanConfig(body?.config) },
      members: [{ account_id: accountId, meta: cleanMeta(body?.join_info?.meta), connections: [newConnection(body?.join_info?.connection)],
        revision: 0, updated_at: time, joined_at: time, role: 'CAPTAIN' }],
      applicants: [], meta: cleanMeta(body?.meta), invites: [], revision: 0, intentions: [] };
    parties.set(party.id, party); memberOf.set(accountId, party.id);
    return party;
  }
  function joinParty(party, accountId, body) {
    if (memberIn(party, accountId)) return { status: 'JOINED', party_id: party.id };
    const invited = party.invites.some(entry => entry.sent_to === accountId) || party.members.some(member => livePings(accountId).has(member.account_id));
    const friend = party.members.some(member => store.areFriends(member.account_id, accountId));
    if (!invited && !(party.config.joinability === 'OPEN' && friend)) throw partyError(403, 'party_join_forbidden', 'Tu ne peux pas rejoindre ce groupe.', [party.id]);
    if (party.members.length >= party.config.max_size) throw partyError(409, 'party_is_full', 'Ce groupe est complet.', [party.id]);
    const previous = partyOf(accountId);
    if (previous) removeMember(previous, accountId, 'MEMBER_LEFT');
    const time = now(), connection = newConnection(body?.connection);
    const member = { account_id: accountId, meta: cleanMeta(body?.meta), connections: [connection], revision: 0, updated_at: time, joined_at: time, role: 'MEMBER' };
    party.members.push(member); memberOf.set(accountId, party.id); party.updated_at = time;
    party.invites = party.invites.filter(entry => entry.sent_to !== accountId);
    for (const other of party.members) livePings(accountId).delete(other.account_id);
    broadcast(party, notice(party, 'MEMBER_JOINED', { revision: 0, account_id: accountId, account_dn: displayName(accountId), connection,
      member_state_updated: member.meta, joined_at: time, updated_at: time }));
    return { status: 'JOINED', party_id: party.id };
  }
  /** MEMBER_LEFT or MEMBER_EXPIRED reach those who stay; a kicked member learns it too. The oldest member takes over a captain. */
  function removeMember(party, accountId, type) {
    const index = party.members.findIndex(member => member.account_id === accountId);
    if (index < 0) return;
    const [member] = party.members.splice(index, 1);
    memberOf.delete(accountId); party.updated_at = now();
    const body = notice(party, type, { account_id: accountId, member_state_updated: {} });
    broadcast(party, body);
    if (type === 'MEMBER_KICKED') notify(accountId, body);
    if (!party.members.length) { parties.delete(party.id); return; }
    if (member.role === 'CAPTAIN') promote(party, party.members[0]);
  }
  function promote(party, member) {
    for (const other of party.members) other.role = 'MEMBER';
    member.role = 'CAPTAIN'; party.updated_at = now();
    broadcast(party, notice(party, 'MEMBER_NEW_CAPTAIN', { account_id: member.account_id, account_dn: displayName(member.account_id),
      member_state_updated: {}, joined_at: member.joined_at, updated_at: party.updated_at }));
  }
  function updateParty(party, accountId, body) {
    if (captainOf(party)?.account_id !== accountId) throw partyError(403, 'party_change_forbidden', 'Seul le chef du groupe peut le modifier.', [accountId]);
    checkRevision(body?.revision, party.revision, party.id);
    const removed = applyMeta(party.meta, body?.meta);
    Object.assign(party.config, cleanConfig(body?.config));
    party.revision = Math.max(party.revision, Number.isInteger(body?.revision) ? body.revision : party.revision) + 1;
    party.updated_at = now();
    broadcast(party, notice(party, 'PARTY_UPDATED', { captain_id: accountId, party_state_updated: updatedMeta(body?.meta), party_state_removed: removed,
      party_state_overridden: {}, party_state_overriden: {}, party_privacy_type: party.config.joinability, party_type: party.config.type,
      party_sub_type: party.config.sub_type, max_number_of_members: party.config.max_size, invite_ttl_seconds: party.config.invite_ttl,
      created_at: party.created_at, updated_at: party.updated_at }));
  }
  function updateMember(party, memberId, accountId, body) {
    if (memberId !== accountId) throw forbidden();
    const member = memberIn(party, accountId);
    if (!member) throw partyError(404, 'member_not_found', 'Ce joueur n’est pas dans le groupe.', [accountId]);
    checkRevision(body?.revision, member.revision, party.id);
    const removed = applyMeta(member.meta, body);
    member.revision = Math.max(member.revision, Number.isInteger(body?.revision) ? body.revision : member.revision) + 1;
    member.updated_at = now();
    broadcast(party, notice(party, 'MEMBER_STATE_UPDATED', { revision: member.revision, account_id: accountId, account_dn: displayName(accountId),
      member_state_updated: updatedMeta(body), member_state_removed: removed, joined_at: member.joined_at, updated_at: member.updated_at }));
  }
  function ping(pinger, invitee, meta) {
    if (!store.areFriends(pinger, invitee)) throw partyError(403, 'ping_forbidden', 'Vous devez être amis.', [invitee]);
    const time = clock(), entry = { sent_by: pinger, sent_to: invitee, sent_at: new Date(time).toISOString(),
      expires_at: new Date(time + PING_TTL_SECONDS * 1000).toISOString(), meta: cleanMeta(meta) };
    let map = pings.get(invitee);
    if (!map) pings.set(invitee, map = new Map());
    map.set(pinger, entry);
    notify(invitee, { sent: entry.sent_at, type: PARTY_NOTIFICATION('PING'), ns: NS, pinger_id: pinger, pinger_dn: displayName(pinger), expires: entry.expires_at, meta: entry.meta });
    return entry;
  }
  function invite(party, inviter, invitee, meta, sendPing) {
    if (!memberIn(party, inviter)) throw partyError(403, 'party_change_forbidden', 'Tu n’es pas dans ce groupe.', [inviter]);
    if (!store.areFriends(inviter, invitee)) throw partyError(403, 'invite_forbidden', 'Vous devez être amis.', [invitee]);
    if (memberIn(party, invitee)) throw partyError(409, 'user_already_in_party', 'Ce joueur est déjà dans le groupe.', [invitee]);
    const time = clock(), entry = { party_id: party.id, sent_by: inviter, meta: cleanMeta(meta), sent_to: invitee, sent_at: new Date(time).toISOString(),
      updated_at: new Date(time).toISOString(), expires_at: new Date(time + party.config.invite_ttl * 1000).toISOString(), status: 'SENT' };
    party.invites = party.invites.filter(other => other.sent_to !== invitee).concat(entry);
    notify(invitee, { sent: entry.sent_at, type: PARTY_NOTIFICATION('INITIAL_INVITE'), ns: NS, party_id: party.id, inviter_id: inviter,
      inviter_dn: displayName(inviter), invitee_id: invitee, meta: entry.meta, sent_at: entry.sent_at, updated_at: entry.updated_at,
      friends_ids: party.members.map(member => member.account_id).filter(member => store.areFriends(member, invitee)), members_count: party.members.length });
    if (sendPing) ping(inviter, invitee, meta);
  }

  function partyRoute(accountId, method, route, query, body) {
    let match;
    if (route === '/parties' && method === 'POST') return [200, createParty(accountId, body)];
    // Sent by the pinger: the account in the path is the invitee's.
    if ((match = route.match(new RegExp(`^/user/(${ID})/pings/(${ID})$`))) && method === 'POST') {
      if (match[2] !== accountId) throw forbidden();
      return [200, ping(accountId, match[1], body)];
    }
    if ((match = route.match(new RegExp(`^/user/(${ID})(/.*)?$`)))) {
      if (match[1] !== accountId) throw forbidden();
      const rest = match[2] ?? '';
      if (rest === '' && method === 'GET') {
        const invites = [...parties.values()].flatMap(party => party.invites.filter(entry => entry.sent_to === accountId));
        return [200, { current: [partyOf(accountId)].filter(Boolean), pending: [], invites, pings: [...livePings(accountId).values()] }];
      }
      if (rest === '/notifications/undelivered/count' && method === 'GET') return [200, { count: 0 }];
      if ((match = rest.match(new RegExp(`^/pings/(${ID})(/parties|/join)?$`)))) {
        const pinger = match[1], party = partyOf(pinger);
        if (!match[2] && method === 'DELETE') { livePings(accountId).delete(pinger); return [204]; }
        if (match[2] === '/parties' && method === 'GET') return [200, party && canSee(party, accountId) ? [party] : []];
        if (match[2] === '/join' && method === 'POST') {
          if (!party) throw partyError(404, 'party_not_found', 'Ce joueur n’a pas de groupe.', [pinger]);
          return [200, joinParty(party, accountId, body)];
        }
      }
      throw notFound();
    }
    if (!(match = route.match(new RegExp(`^/parties/(${ID})(/.*)?$`)))) throw notFound();
    const party = findParty(match[1]), rest = match[2] ?? '';
    if (rest === '' && method === 'GET') { if (!canSee(party, accountId)) throw forbidden(); return [200, party]; }
    if (rest === '' && method === 'PATCH') { updateParty(party, accountId, body); return [204]; }
    if ((match = rest.match(new RegExp(`^/members/(${ID})(/meta|/join|/promote)?$`)))) {
      const target = match[1];
      if (match[2] === '/join' && method === 'POST') { if (target !== accountId) throw forbidden(); return [200, joinParty(party, accountId, body)]; }
      if (match[2] === '/meta' && method === 'PATCH') { updateMember(party, target, accountId, body); return [204]; }
      if (match[2] === '/promote' && method === 'POST') {
        if (captainOf(party)?.account_id !== accountId) throw partyError(403, 'party_change_forbidden', 'Seul le chef peut nommer un nouveau chef.', [accountId]);
        const member = memberIn(party, target);
        if (!member) throw partyError(404, 'member_not_found', 'Ce joueur n’est pas dans le groupe.', [target]);
        promote(party, member); return [204];
      }
      if (!match[2] && method === 'DELETE') {
        if (target !== accountId && captainOf(party)?.account_id !== accountId) throw partyError(403, 'party_change_forbidden', 'Seul le chef peut exclure.', [accountId]);
        if (!memberIn(party, target)) throw partyError(404, 'member_not_found', 'Ce joueur n’est pas dans le groupe.', [target]);
        removeMember(party, target, target === accountId ? 'MEMBER_LEFT' : 'MEMBER_KICKED'); return [204];
      }
    }
    if ((match = rest.match(new RegExp(`^/invites/(${ID})(/decline)?$`)))) {
      const invitee = match[1], entry = party.invites.find(other => other.sent_to === invitee);
      if (!match[2] && method === 'POST') { invite(party, accountId, invitee, body, query.get('sendPing') === 'true'); return [204]; }
      if (match[2] === '/decline' && method === 'POST') {
        if (invitee !== accountId) throw forbidden();
        party.invites = party.invites.filter(other => other !== entry);
        if (entry) notify(entry.sent_by, { sent: now(), type: PARTY_NOTIFICATION('INVITE_DECLINED'), ns: NS, party_id: party.id, inviter_id: entry.sent_by,
          invitee_id: accountId, invitee_dn: displayName(accountId), sent_at: entry.sent_at, updated_at: now() });
        return [204];
      }
      if (!match[2] && method === 'DELETE') {
        if (!memberIn(party, accountId)) throw forbidden();
        party.invites = party.invites.filter(other => other !== entry);
        if (entry) notify(invitee, { sent: now(), type: PARTY_NOTIFICATION('INVITE_CANCELLED'), ns: NS, party_id: party.id, inviter_id: entry.sent_by,
          inviter_dn: displayName(entry.sent_by), invitee_id: invitee, cancelled_at: now() });
        return [204];
      }
    }
    throw notFound();
  }

  /** One forwarded game request, already authenticated as `account`: [status, body?]. */
  function epic(account, method, pathname, query, body) {
    const accountId = account.accountId;
    let match;
    if (pathname === '/account/api/public/account' && method === 'GET')
      return [200, store.accountsByIds(query.getAll('accountId')).map(other => ({ id: other.accountId, displayName: other.displayName, externalAuths: {} }))];
    if ((match = pathname.match(/^\/account\/api\/public\/account\/displayName\/([^/]{1,64})$/)) && method === 'GET') {
      const name = decodeURIComponent(match[1]), other = store.accountByDisplayName(name);
      if (!other) throw new EpicError(404, 'account.account_not_found', 'Aucun compte SaturnFN avec ce pseudo.', [name], 'account');
      return [200, { id: other.accountId, displayName: other.displayName, externalAuths: {} }];
    }
    if ((match = pathname.match(new RegExp(`^/account/api/public/account/(${ID})$`))) && method === 'GET') {
      const other = store.accountsByIds([match[1]])[0];
      if (!other) throw new EpicError(404, 'account.account_not_found', 'Compte introuvable.', [match[1]], 'account');
      return [200, { id: other.accountId, displayName: other.displayName, externalAuths: {} }];
    }
    if ((match = pathname.match(new RegExp(`^/friends/api/(?:v1|public/friends)/(${ID})(/.*)?$`)))) {
      if (match[1] !== accountId) throw forbidden();
      const legacy = pathname.startsWith('/friends/api/public/'), rest = match[2] ?? '';
      if (legacy && rest === '' && method === 'GET') {
        const all = store.friendships(accountId), item = (entry, status, direction) => ({ accountId: entry.accountId, status, direction, created: entry.created, favorite: false });
        return [200, [...all.friends.map(entry => item(entry, 'ACCEPTED', 'OUTBOUND')), ...all.incoming.map(entry => item(entry, 'PENDING', 'INBOUND')),
          ...all.outgoing.map(entry => item(entry, 'PENDING', 'OUTBOUND'))]];
      }
      const lists = { '/summary': () => summary(accountId), '/friends': () => summary(accountId).friends, '/incoming': () => summary(accountId).incoming,
        '/outgoing': () => summary(accountId).outgoing, '/suggested': () => [], '/blocklist': () => [], '/settings': () => settings, '/recent/fortnite': () => [] };
      if (method === 'GET' && lists[rest]) return [200, lists[rest]()];
      if (rest === '/settings' && method === 'PUT') return [200, settings];
      const friend = rest.match(new RegExp(`^(?:/friends)?/(${ID})(/alias|/note)?$`));
      if (friend && !friend[2]) {
        if (method === 'POST') { addFriend(accountId, friend[1]); return [204]; }
        if (method === 'DELETE') { removeFriend(accountId, friend[1]); return [204]; }
        if (method === 'GET') {
          const entry = store.friendships(accountId).friends.find(other => other.accountId === friend[1]);
          if (!entry) throw friendError(404, 'friendship_not_found', 'Cette amitié n’existe pas.', [friend[1]]);
          return [200, friendItem(entry)];
        }
      }
      // Aliases, notes and blocking are not kept yet: accepted so the game's menus do not fail.
      if ((friend && friend[2] && ['PUT', 'DELETE'].includes(method)) || (/^\/blocklist\/[a-f0-9]{32}$/.test(rest) && ['POST', 'DELETE'].includes(method))) return [204];
      throw notFound();
    }
    if ((match = pathname.match(/^\/party\/api\/v1\/Fortnite(\/.*)$/))) return partyRoute(accountId, method, match[1], query, body);
    throw notFound();
  }

  return { connect, expire, setPresence, onlineFriends, relay, epic, online, parties, notify, connectedAccountIds: () => [...streams.keys()],
    connectLauncher, launcherFriends, outfitChanged, selfActivity, addFriend, removeFriend, launcherAccountIds: () => [...launchers.keys()], activityCounts };
}

module.exports = { createSocial, EpicError };
