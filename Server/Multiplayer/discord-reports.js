'use strict';

const { STRIDE } = require('./match-replay');
const REPORT_CHANNEL = '9000000000010252487';
const ACTION = /^report:(ban|leave|video):([a-f0-9]{24})$/;
const ID = /^\d{15,21}$/;
const mentions = { parse: [] };
const quote = value => String(value).replace(/([\\`*_~|<>[\]])/g, '\\$1').replace(/@/g, '@\u200b');

// Standalone playback. Only fixed-size, numeric samples enter the file, never the player's free text or account ID.
function replayFile(base64) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || Buffer.from(base64, 'base64').length % STRIDE) throw Error('Replay invalide');
  return `<!doctype html><html lang="fr"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>SaturnFN • Replay de modération</title>
<style>
body{background:#0b1220;color:#edf5ff;font:16px system-ui;margin:4vh auto;padding:0 4%;max-width:880px}
h1{font-size:24px}p{color:#b6cadf;line-height:1.5}canvas,input{display:block;width:100%;margin:15px 0;accent-color:#48e1bc}
canvas{border-radius:14px}button,select{padding:9px 14px;border:0;border-radius:7px;background:#253b53;color:white;font:inherit;cursor:pointer}
button:first-of-type{background:#48e1bc;color:#082b30}output{margin:0 10px;font-variant-numeric:tabular-nums}
</style><h1>SaturnFN · Replay de modération</h1>
<canvas width="960" height="540" id="map"></canvas>
<input id="seek" aria-label="Position" type="range" min="0" value="0" step="1">
<button id="play">Lecture</button> <button id="back">−5 s</button> <button id="next">+5 s</button>
<select id="speed" aria-label="Vitesse"><option>0.25</option><option>0.5</option><option selected>1</option><option>2</option><option>4</option><option>8</option><option>16</option></select> ×
<output id="clock"></output><p id="stats"></p>
<p>Vue du dessus · Une case vaut 10 m. La flèche indique la visée du joueur signalé. Le point rouge situe l’adversaire humain le plus proche dans un rayon de 300 m. Les traits jaunes sur la barre indiquent les éliminations.</p>
<p>Reconstitution des données de l’hôte à 4 images/s au maximum. Le terrain, les constructions, les bots et les obstacles ne sont pas représentés. Les tirs entre deux mesures peuvent manquer.</p>
<script>
const byId = id => document.getElementById(id), ctx = byId('map').getContext('2d'), seek = byId('seek'), play = byId('play');
const data = new DataView(Uint8Array.from(atob('${base64}'), c => c.charCodeAt(0)).buffer);
const frames = [];
for (let i=0;i<data.byteLength;i+=${STRIDE}) {
  const int=n=>data.getInt32(i+n,true), short=n=>data.getInt16(i+n,true), byte=n=>data.getUint8(i+n);
  frames.push({t:int(0),x:int(4),y:int(8),z:int(12),yaw:short(16)/10,pitch:short(18)/10,
    hp:byte(20),shield:byte(21),kills:byte(22),flags:byte(23),dx:short(24),dy:short(26),dz:short(28)});
}
const end = frames.at(-1).t, time = ms => Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
let pos=frames[0].t, last=0, running=false;
seek.min=pos; seek.max=end;
const kills=frames.filter((f,i)=>i && f.kills>frames[i-1].kills);
function draw() {
  let lo=0, hi=frames.length;
  while(lo+1<hi){ const mid=(lo+hi)>>1; if(frames[mid].t<=pos)lo=mid;else hi=mid; }
  const f=frames[lo], a=f.yaw*Math.PI/180, gap=pos-f.t>750;
  ctx.fillStyle='#101f34';ctx.fillRect(0,0,960,540);
  ctx.fillStyle='#21344c';
  for(let x=480-f.x*.6%60-540;x<960;x+=60)ctx.fillRect(x,0,1,540);
  for(let y=270-f.y*.6%60-360;y<540;y+=60)ctx.fillRect(0,y,960,1);
  ctx.beginPath();ctx.strokeStyle='#48e1bc';ctx.lineWidth=3;
  for(let i=lo;i>=0 && f.t-frames[i].t<8000;i--){
    const p=frames[i]; if(i<lo && frames[i+1].t-p.t>750)break;
    ctx.lineTo(480+(p.x-f.x)*.6,270+(p.y-f.y)*.6);
  }
  ctx.stroke();ctx.save();ctx.translate(480,270);ctx.rotate(a);
  ctx.fillStyle=f.flags&2?'#ffd069':'#48e1bc';ctx.fillRect(0,-1,480,2);
  ctx.beginPath();ctx.moveTo(18,0);ctx.lineTo(-12,-12);ctx.lineTo(-6,0);ctx.lineTo(-12,12);ctx.fill();ctx.restore();
  const dist=Math.hypot(f.dx,f.dy,f.dz)/10;
  if(dist){ctx.fillStyle='#ff6478';ctx.beginPath();ctx.arc(480+f.dx*.6,270+f.dy*.6,8,0,Math.PI*2);ctx.fill();}
  ctx.fillStyle='#0b1220';ctx.fillRect(0,0,960,58);
  ctx.font='bold 22px system-ui';ctx.fillStyle='#48e1bc';ctx.fillText(f.hp+' PV',24,37);
  ctx.fillStyle='#72baff';ctx.fillText(f.shield+' bouclier',145,37);ctx.fillStyle='white';ctx.fillText(f.kills+' élim.',348,37);
  ctx.fillText(gap?'Données manquantes':[[16,'Bus'],[8,'Éliminé'],[4,'K.-O.'],[2,'Tir'],[1,'Visée']].filter(r=>f.flags&r[0]).map(r=>r[1]).join(' · '),545,37);
  ctx.fillStyle='#48e1bc';ctx.fillRect(0,531,960*pos/(end||1),9);
  ctx.fillStyle='#ffd069';for(const k of kills)ctx.fillRect(958*k.t/(end||1),520,3,20);
  byId('stats').textContent='Altitude '+(f.z/10).toFixed(1)+' m · Visée '+f.yaw+'° / '+f.pitch+'°'+(dist?' · Adversaire à '+dist.toFixed(1)+' m':'');
  seek.value=pos;byId('clock').textContent=time(pos)+' / '+time(end);
}
function move(t){pos=Math.min(end,Math.max(frames[0].t,t));draw();}
function tick(now){if(!running)return;move(pos+(now-last)*Number(byId('speed').value));last=now;
  if(pos>=end){running=false;play.textContent='Lecture';}else requestAnimationFrame(tick);}
let raf;
play.onclick=()=>{running=!running;play.textContent=running?'Pause':'Lecture';
  if(running){if(pos>=end)pos=frames[0].t;last=performance.now();raf=requestAnimationFrame(tick);}else cancelAnimationFrame(raf);};
seek.oninput=()=>move(Number(seek.value));byId('back').onclick=()=>move(pos-5000);byId('next').onclick=()=>move(pos+5000);draw();
</script></html>`;
}

const videoButton = id => ({ type: 2, style: 1, label: 'Vidéo', custom_id: 'report:video:' + id });

function videoMessage(video) {
  if (video?.key) return '[Lire la vidéo](https://saturnfn.invalid/v1/replays/' + video.key + ') · Lien privé valable 10 minutes. Ne le partage pas.';
  if (video?.status === 'uploading')
    return '**Transfert en cours · ' + video.percent + ' %**\nClique à nouveau sur « Vidéo » pour actualiser.';
  if (video?.status === 'stalled') {
    const progress = Number.isInteger(video.percent) ? ' à ' + video.percent + ' %' : '';
    return '**Vidéo indisponible.** Transfert interrompu' + progress + '.';
  }
  if (video?.status === 'missing') return '**Vidéo indisponible pour le moment.** Le serveur n’a encore rien reçu du launcher.';
  if (video?.status === 'unavailable') return '**Vidéo indisponible.** Le serveur n’a reçu aucun fichier complet dans les 15 minutes suivant le signalement.';
  if (video?.status === 'expired') return '**Vidéo indisponible.** Le délai de conservation de 48 h est dépassé.';
  return '**Vidéo indisponible pour ce signalement.**';
}

function reportMessage(report) {
  const { id, accused, accusedId, reporter, reason, details, mode, matchId, dedicated, replay, days } = report;
  const body = { nonce: id, enforce_nonce: true, allowed_mentions: mentions,
    embeds: [{ title: 'Signalement en jeu · ' + accused, color: 0xffb340, fields: [
      { name: 'Joueur signalé', value: quote(accused) + ' · `' + accusedId + '`' },
      { name: 'Signalé par', value: quote(reporter), inline: true }, { name: 'Motif', value: quote(reason), inline: true },
      ...(details ? [{ name: 'Commentaire du joueur', value: quote(details).slice(0, 1024) }] : []),
      { name: 'Partie', value: mode + ' · ' + (dedicated ? 'Serveur dédié' : 'Hôte joueur') + ' · `' + matchId + '`' },
      { name: 'Vidéo du joueur', value: 'Clique sur « Vidéo » pour suivre le transfert ou lire la vidéo pendant 48 h.' },
      { name: 'Replay 2D', value: replay ? 'Télécharge le fichier HTML et ouvre-le dans un navigateur. Vue 2D des mesures de l’hôte.'
        : 'Aucune mesure reçue de l’hôte pour ce joueur.' },
    ] }], components: [{ type: 1, components: [
      { type: 2, style: 4, label: 'Ban · ' + days + ' j', custom_id: 'report:ban:' + id },
      { type: 2, style: 2, label: 'Laisser', custom_id: 'report:leave:' + id }, videoButton(id),
    ] }] };
  if (!replay) return body;
  const form = new FormData();
  form.append('payload_json', JSON.stringify(body));
  form.append('files[0]', new Blob([replayFile(replay)], { type: 'text/html' }), 'replay-' + id + '.html');
  return form;
}

function createReportController({ api, guild, channel = REPORT_CHANNEL, botId, canSend, url, key, fetchImpl = fetch, log = console.error }) {
  let busy = false, retryAt = 0;
  async function service(action, args = {}) {
    const response = await fetchImpl(url + '/internal/discord/reports/' + action, { method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
      signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw Error('Service de signalements HTTP ' + response.status);
    return response.json();
  }
  async function tick() {
    if (busy || !canSend() || Date.now() < retryAt) return;
    busy = true;
    try {
      const report = await service('next');
      if (!report) return;
      const message = await api('POST', '/channels/' + channel + '/messages', reportMessage(report));
      await service('sent', { id: report.id, messageId: message.id });
    } catch (error) {
      retryAt = Date.now() + (error.retryAfter || 15) * 1000;
      log('Signalements Discord · ' + error.message);
    } finally { busy = false; }
  }
  async function interaction(data) {
    const match = ACTION.exec(data.data?.custom_id);
    if (!match || data.type !== 3 || data.guild_id !== guild || data.channel_id !== channel ||
        !botId() || data.message?.author?.id !== botId()) return;
    const reply = (type, body) => api('POST', '/interactions/' + data.id + '/' + data.token + '/callback',
      { type, data: { ...body, allowed_mentions: mentions } });
    const moderator = data.member?.user?.id;
    try {
      const permissions = data.member?.permissions;
      // BAN_MEMBERS or ADMINISTRATOR. Visibility of the channel alone grants no moderation rights.
      if (!ID.test(moderator) || !/^\d+$/.test(permissions) || !(BigInt(permissions) & 12n))
        return await reply(4, { flags: 64, content: 'Permission « Bannir des membres » requise.' });
      if (match[1] === 'video') {
        const video = await service('video', { id: match[2], messageId: data.message.id });
        return await reply(4, { flags: 64, content: videoMessage(video) });
      }
      const result = await service('decide', { id: match[2], messageId: data.message.id, moderator, decision: match[1] });
      if (!result) return await reply(4, { flags: 64, content: 'Signalement introuvable ou en cours de livraison.' });
      await reply(7, { components: [{ type: 1, components: [videoButton(match[2])] }], content: (result.decision === 'ban' ? 'Compte SaturnFN banni' : 'Classé sans suite') +
        ' · <@' + result.moderator + '>' });
    } catch (error) {
      log('Signalement Discord · ' + error.message);
      const content = match[1] === 'video' ? 'Impossible de vérifier la vidéo pour le moment. Réessaie dans un instant.'
        : 'Décision non confirmée. Réessaie dans un instant.';
      await reply(4, { flags: 64, content }).catch(() => {});
    }
  }
  return { tick, interaction };
}

module.exports = { REPORT_CHANNEL, createReportController, reportMessage, replayFile };
