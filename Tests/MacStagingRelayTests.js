'use strict';
// Run in a child with an ephemeral, local-only trust anchor. No system trust changes.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const https=require('node:https'), dgram=require('node:dgram');
const backend=process.env.TEST_BACKEND || path.resolve(__dirname,'../Server/Multiplayer');
const {RelayHub}=require(path.join(backend,'relay'));
const {MatchCoordinator}=require(path.join(backend,'matchmaking'));
const {MacSlot,macConfig}=require(process.env.TEST_MAC_AGENT || '../Tools/MacServer/agent');
const {openMatchRelay}=require(process.env.TEST_LAUNCHER_RELAY || '../Launcher/src/main/match-relay.ts');
const ip='127.0.0.1';
async function exercise(dir) {
  const hub=new RelayHub();
  const server=https.createServer({key:fs.readFileSync(path.join(dir,'key.pem')),cert:fs.readFileSync(path.join(dir,'cert.pem'))});
  server.on('upgrade',(req,socket,head)=>{if(!hub.upgrade(req,socket,head))socket.destroy();});
  const sockets=[];
  async function udp(){
    const socket=dgram.createSocket('udp4');
    sockets.push(socket);
    socket.bind(0,ip);await once(socket,'listening');return socket;
  }
  try {
    server.listen(0,ip);await once(server,'listening');
    const endpoint=ip+':'+server.address().port;
    const game=await udp(), users=[await udp(),await udp()];
    const cfg=macConfig({SATURN_SERVER_URL:'https://'+endpoint,SATURN_SERVER_USERNAME:'fixture',
      SATURN_SERVER_PASSWORD:'fixture',SATURN_GAME_ROOT:dir,SATURN_DIRECT:'1'});
    assert.equal(cfg.direct,null);
    const mac=new MacSlot({...cfg,work:dir,logs:dir,port:game.address().port});
    for(const id of ['first','second']){
      const tickets=hub.create(id,'host',['host','one','two']);
      const members=['host','one','two'].map(name=>({id:name,account:{accountId:name},mode:'lategame_solo',
        multiplayer:true,isHost:name==='host',dedicated:name==='host'}));
      const group={dedicated:true,members};
      const messages=new Map();
      const coordinator=Object.assign(Object.create(MatchCoordinator.prototype),{
        publicUrl:cfg.server,nativeAgents:new Set(),authenticatedAgent:()=>true,
        arenaAgent:name=>message=>messages.set(name,message),
        multiplayerAgent:name=>message=>messages.set(name,message)
      });
      for(const job of members)coordinator.sendStart(job,group,tickets.get(job.id));
      const relay=name=>messages.get(name).multiplayer.relay;
      assert.equal(messages.get('one').multiplayer.dedicatedHost,true);
      assert.equal(messages.get('host').multiplayer.maxPlayers,2);
      const signal=AbortSignal.timeout(5000);
      const host=await mac.openRelay(relay('host'),signal);
      const guests=await Promise.all(['one','two'].map(job=>openMatchRelay(relay(job),signal)));
      const ports=new Set();
      for(const [i,user] of users.entries()){
        const payload=Buffer.from(id+'-'+i);
        const incoming=once(game,'message',{signal});
        user.send(payload,guests[i].port,ip);
        const [data,peer]=await incoming;
        assert.deepEqual(data,payload);assert.equal(peer.address,ip);ports.add(peer.port);
        const reply=once(user,'message',{signal});
        game.send(data,peer.port,peer.address);
        assert.deepEqual((await reply)[0],payload);
      }
      assert.equal(ports.size,2);
      hub.remove(id);
      await Promise.all([host,...guests].map(r=>r.closed));
      assert.equal(hub.jobs.size,0);assert.equal(hub.tokens.size,0);
      await assert.rejects(openMatchRelay(relay('one'),signal));
    }
  } finally {
    hub.close();server.closeAllConnections();server.close();
    for(const s of sockets)s.close();
  }
}
if(process.argv[2]==='--exercise'){
  exercise(process.argv[3]).catch(e=>{console.error(e);process.exitCode=1;});
} else require('node:test')('launcher ↔ VPS ↔ Mac over verified local WSS, two guests, two rounds and revoked tickets',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'saturn-integration-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'cert.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=cert\n[dn]\n[cert]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-newkey','rsa:2048','-nodes','-x509','-days','1','-config','cert.cnf','-subj','/CN=localhost','-keyout','key.pem','-out','cert.pem'],{cwd:dir,stdio:'pipe'});
  const env={PATH:process.env.PATH,HOME:dir,NODE_EXTRA_CA_CERTS:path.join(dir,'cert.pem')};
  for(const key of ['TEST_MAC_AGENT','TEST_BACKEND','TEST_LAUNCHER_RELAY'])
    if(process.env[key])env[key]=path.resolve(process.env[key]);
  execFileSync(process.execPath,[__filename,'--exercise',dir],{cwd:dir,env,timeout:15000});
});
