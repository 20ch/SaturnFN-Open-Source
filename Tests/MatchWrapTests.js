'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadout, buildMatchConfig } = require('../Server/Multiplayer/match-config');
const { nativeArguments, validateNativeConfig } = require('../Tools/Match/native-config');
const { hostArguments } = require('../Tools/Match/arguments');

const character = 'AthenaCharacter:CID_Test', first = 'AthenaItemWrap:Wrap_A', last = 'AthenaItemWrap:Wrap_B';
const asset = '/Game/Athena/Items/Cosmetics/ItemWraps/Wrap_B.Wrap_B';
function locker(wraps) {
  const items = Object.fromEntries([character, first, last].map(templateId =>
    [templateId, { templateId, attributes: { favorite: templateId === last } }]));
  return { items, stats: { attributes: { favorite_character: character, favorite_itemwraps: wraps } } };
}
const wrapsOf = args => args.flatMap((arg, i) => arg === '--wrap' ? [args[i + 1]] : []);

test('sparse wrap indices and random favorites survive online and local match preparation', t => {
  const host = '1'.repeat(32), guest = '2'.repeat(32);
  const profile = locker([first, '', '', 'AthenaItemWrap:Wrap_Random', '', '', last]);
  const selected = loadout(profile, () => 0);
  assert.deepEqual(selected.stats.attributes.favorite_itemwraps, [first, '', '', last, '', '', last]);
  const config = buildMatchConfig('duo', selected, { [last]: { path: asset } }, [host, guest]);
  const visitor = buildMatchConfig('duo', loadout(locker(['', last])), { [last]: { path: asset } });
  config.players = [{ accountId: host, cosmetics: config.cosmetics }, { accountId: guest, cosmetics: visitor.cosmetics }];
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'match-wraps-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const args = nativeArguments(config, 'duo', 42, { folder });
  assert.deepEqual(wrapsOf(args), ['0:Wrap_A', '3:Wrap_B', '6:Wrap_B']);
  assert.deepEqual(wrapsOf(hostArguments('duo', { athena: profile }, 42, 0)), wrapsOf(args));
  assert.ok(args.includes(`Wrap6:${asset}`));
  const lines = fs.readFileSync(path.join(folder, 'player-cosmetics.txt'), 'utf8').split('\n');
  assert.deepEqual(lines.filter(line => line.startsWith(guest) && line.includes(' Wrap')),
    [`${guest} item Wrap1 Wrap_B`, `${guest} path Wrap1 ${asset}`]);
});

test('all seven wraps fit alongside six emotes and invalid slots cannot reach the native host', () => {
  const profile = locker(Array(7).fill(first));
  const dance = 'AthenaDance:EID_Test';
  profile.items[dance] = { templateId: dance };
  profile.stats.attributes.favorite_dance = Array(6).fill(dance);
  const config = buildMatchConfig('solo', loadout(profile));
  assert.equal(config.cosmetics.length, 18);
  assert.deepEqual(wrapsOf(nativeArguments(config, 'solo', 42)), Array.from({ length: 7 }, (_, i) => `${i}:Wrap_A`));
  for (const slot of ['wrap7', 'wrap00', 'wrap-1', 'wrap0']) {
    const invalid = structuredClone(config);
    invalid.cosmetics.at(-1).slot = slot;
    assert.throws(() => validateNativeConfig(invalid, 'solo'));
  }
  assert.throws(() => buildMatchConfig('solo', locker([character])));
  assert.throws(() => hostArguments('solo', { athena: locker([character]) }, 42, 0));
  const missing = locker(['AthenaItemWrap:Wrap_NotOwned', '', last]);
  assert.deepEqual(wrapsOf(nativeArguments(buildMatchConfig('solo', loadout(missing)), 'solo', 42)), ['2:Wrap_B']);
  assert.throws(() => hostArguments('solo', { athena: missing }, 42, 0));
});
