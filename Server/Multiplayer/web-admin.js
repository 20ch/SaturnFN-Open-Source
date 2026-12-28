'use strict';
const {randomBytes} = require('node:crypto');
const {verifyPassword} = require('./passwords');

const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0,10);

// A match record represents one account reaching the running phase, not a whole lobby.
function overview(db, now = Date.now()) {
  const today = Math.floor(now / DAY);
  const days = Array.from({length:90}, (_,i) => ({
    date: iso((today-89+i)*DAY), created:0, players:0, starts:0
  }));
  const accounts = new Map();
  for (const {account_id, created_at} of db.prepare('SELECT account_id,created_at FROM accounts').iterate()) {
    accounts.set(account_id,new Set());
    const d = days[Math.floor(Date.parse(created_at)/DAY)-today+89];
    if (d) d.created++;
  }
  const periods = [7,30,90].map(length=>({length,players:0,previous:0,seconds:0,finished:0,modes:new Map()}));
  let starts=0, finished=0;
  for (const m of db.prepare('SELECT account_id,started_at,ended_at,duration_seconds,mode FROM matches').iterate()) {
    const seen = accounts.get(m.account_id);
    const day = Math.floor(Date.parse(m.started_at)/DAY);
    if (!seen || !Number.isFinite(day) || day>today) continue;
    starts++;
    if (m.ended_at) finished++;
    const age = today-day, d = days[89-age];
    if (d) {
      d.starts++;
      if (!seen.has(day)) d.players++;
    }
    seen.add(day);
    for (const p of periods) {
      if (age>=p.length) continue;
      if (m.ended_at) { p.finished++; p.seconds+=m.duration_seconds; }
      if (!p.modes.has(m.mode)) p.modes.set(m.mode,{mode:m.mode,starts:0,ids:new Set()});
      const mode=p.modes.get(m.mode);
      mode.starts++;
      mode.ids.add(m.account_id);
    }
  }
  const retention=[1,7,14,30].map(day=>({day,eligible:0,returned:0}));
  let played=0, repeat=0;
  for (const seen of accounts.values()) {
    if (!seen.size) continue;
    played++;
    if (seen.size>1) repeat++;
    const first=Math.min(...seen);
    // Only include fully elapsed UTC days.
    for (const r of retention) if (first+r.day<today) {
      r.eligible++;
      if (seen.has(first+r.day)) r.returned++;
    }
    for (const p of periods) {
      const ages=Array.from(seen,d=>today-d);
      if (ages.some(a=>a<p.length)) p.players++;
      if (ages.some(a=>a>=p.length && a<2*p.length)) p.previous++;
    }
  }
  return {now,accounts:accounts.size,played,repeat,starts,finished,days,retention,
    periods:periods.map(p=>({...p,modes:Array.from(p.modes.values(),m=>({
      mode:m.mode,players:m.ids.size,starts:m.starts
    })).sort((a,b)=>b.starts-a.starts)}))};
}

function adminRoutes({store,clientAddress,readJson,hash=process.env.SATURNFN_WEB_ADMIN_HASH,clock=Date.now}) {
  if (!hash) return {};
  const sessions=new Map(), attempts=new Map();
  const cookie=(id,ttl)=>({'Set-Cookie':'__Host-sfnadmin='+id+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+ttl});
  const token=req=>/(?:^|;\s*)__Host-sfnadmin=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
  const sameSite=req=>req.headers.origin==='https://saturnfn.invalid' && req.headers['x-saturn-admin']==='1';
  let cached;
  return {
    'POST /api/admin/login':async req=>{
      if (!sameSite(req)) return [403];
      const now=clock(), ip=clientAddress(req);
      for (const [k,v] of attempts) if (v.until<=now) attempts.delete(k);
      if (!attempts.has(ip) && attempts.size>=2048) return [429];
      const entry=attempts.get(ip)||{count:0,until:now+900000};
      attempts.set(ip,entry);
      if (++entry.count>5) return [429];
      const {username,password}=await readJson(req,2048);
      if (typeof password!=='string' || !await verifyPassword(password,hash) || username!=='admin.example') return [401];
      attempts.delete(ip);
      for (const [k,end] of sessions) if (end<=now) sessions.delete(k);
      sessions.delete(token(req));
      if (sessions.size>=8) sessions.delete(sessions.keys().next().value);
      const id=randomBytes(32).toString('hex');
      sessions.set(id,clock()+3600000);
      return [204,undefined,cookie(id,3600)];
    },
    'POST /api/admin/logout':async req=>{
      if (!sameSite(req)) return [403];
      sessions.delete(token(req));
      return [204,undefined,cookie('',0)];
    },
    'GET /api/admin/overview':async req=>{
      const now=clock(), end=sessions.get(token(req));
      if (!end || end<=now) return [401];
      if (!cached || now-cached.now>=60000) cached=overview(store.db,now);
      return [200,{...cached,end}];
    }
  };
}
module.exports={adminRoutes,overview};
