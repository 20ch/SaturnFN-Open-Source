'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {overview,adminRoutes}=require('../Server/Multiplayer/web-admin');
const {hashPassword}=require('../Server/Multiplayer/passwords');
const {AccountStore}=require('../Server/Multiplayer/store');
const {createServer}=require('../Server/Multiplayer/server');

test('activation, unique players, complete retention days and period boundaries',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE accounts(account_id,created_at);
    INSERT INTO accounts VALUES ('a','2026-12-01'),('b','2026-12-09'),('c','2026-12-10');
    CREATE TABLE matches(account_id,started_at,ended_at,duration_seconds,mode);
    INSERT INTO matches VALUES ('a','2026-12-01',1,45,'solo'),('a','2026-12-02',1,10,'solo'),
    ('a','2026-12-08',1,60,'duo'),('a','2026-12-08',1,30,'duo'),('b','2026-12-09',NULL,0,'solo');`);
  const r=overview(db,Date.parse('2026-12-10'));
  assert.deepEqual([r.accounts,r.played,r.repeat,r.starts,r.finished],[3,2,1,5,4]);
  assert.deepEqual(r.retention.map(x=>[x.eligible,x.returned]),[[1,1],[1,1],[0,0],[0,0]]);
  assert.deepEqual(r.days.at(-3),{date:'2026-12-08',players:1,starts:2,created:0});
  const p=r.periods[0];
  assert.deepEqual([p.players,p.previous,p.seconds,p.modes[0].players],[2,1,90,1]);
  db.close();
});

test('admin HTTP isolation, password, logout, rate limit and no cache',async t=>{
  const store=new AccountStore(':memory:');
  const password=require('node:crypto').randomUUID();
  const hash=await hashPassword(password);
  assert.deepEqual(adminRoutes({hash:null}),{});
  process.env.SATURNFN_WEB_ADMIN_HASH=hash;
  const server=createServer({store,log:()=>{}});
  delete process.env.SATURNFN_WEB_ADMIN_HASH;
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();store.close()});
  const base='http://127.0.0.1:'+server.address().port+'/api/admin/';
  let cookie='';
  const get=()=>fetch(base+'overview',{headers:{cookie}});
  const post=(route,pw,origin='https://saturnfn.invalid')=>fetch(base+route,{method:'POST',
    headers:{origin,cookie,'x-saturn-admin':'1','content-type':'application/json'},
    body:JSON.stringify({username:'admin.example',password:pw})});
  assert.equal((await get()).status,401);
  assert.equal((await post('login',password,'https://example.org')).status,403);
  assert.equal((await post('login','bad')).status,401);
  const res=await post('login',password);
  assert.equal(res.status,204);
  assert.match(res.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
  cookie=res.headers.get('set-cookie').split(';')[0];
  const data=await get();
  assert.equal(data.headers.get('cache-control'),'no-store');
  assert.equal((await data.json()).accounts,0);
  assert.equal((await post('logout')).status,204);
  assert.equal((await get()).status,401);
  for(let i=0;i<5;i++) assert.equal((await post('login','bad')).status,401);
  assert.equal((await post('login',password)).status,429);
});
