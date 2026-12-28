'use strict';
// Local service administration. No HTTP management port. Run as the dedicated GUI user.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const label = 'cc.saturnfn.staging.host', domain = 'gui/' + process.getuid();
const root = path.resolve(__dirname, '../..');
const home = os.homedir(), base = path.join(home, 'Library/Application Support/SaturnHost');
const config = path.join(base, 'settings.json'), current = path.join(base, 'current');
const plist = path.join(home, 'Library/LaunchAgents', label + '.plist');
const agent = 'Tools/MacServer/agent.js';
const client = 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping';
const run = (file,args) => execFileSync(file,args,{encoding:'utf8',timeout:8000,maxBuffer:4194304}).trim();
function write(file, data) {
  const tmp = file + '.' + randomUUID();
  fs.writeFileSync(tmp,data,{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
}
function validate({url,username,game,password}) {
  const u = new URL(url);
  if (u.origin !== url || u.protocol !== 'https:' || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) ||
    /(^|\.)saturnfn\.invalid$/.test(u.hostname)) throw Error('Origine HTTPS de préproduction distincte requise');
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username || '') || typeof password !== 'string' || !password || /[\r\n\0]/.test(password))
    throw Error('Compte dédié invalide');
  if (!path.isAbsolute(game)) throw Error('Chemin absolu vers Runtime requis');
  return {url,username,game,password};
}
function read() {
  const st = fs.lstatSync(config);
  if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077)) throw Error('Réglages non privés');
  let data;
  try { data = JSON.parse(fs.readFileSync(config,'utf8')); } catch { throw Error('Réglages illisibles'); }
  return validate(data);
}
function definition(dir,node) {
  return {Label:label,ProgramArguments:[node,path.join(dir,'Tools/MacServer/control.js'),'serve'],
    WorkingDirectory:dir,KeepAlive:true,ThrottleInterval:45,ExitTimeOut:35,LimitLoadToSessionType:'Aqua'};
}
function preflight(dir,c) {
  if (process.platform !== 'darwin' || process.versions.node.split('.')[0] !== '24') throw Error('macOS et Node 24 requis');
  for (const [file,mode] of [[path.join(dir,'Binaries/Mac/MacReflectProbe'),5],[path.join(c.game,client),5],[path.join(dir,'Binaries/Mac/FortExternalServer'),5],
    [path.join(dir,'Binaries/Mac/LocalServiceRedirect.dylib'),4]]) {
    fs.accessSync(file,mode);
    if (!run('/usr/bin/file',['-Lb',file]).includes('x86_64')) throw Error('Architecture Intel manquante : '+file);
  }
  run('/usr/bin/arch',['-x86_64','/usr/bin/true']);
  run(process.execPath,['--check',path.join(dir,agent)]);
  run(process.execPath,['-e','require(process.argv[1])',path.join(dir,'Tools/Darling/match-server.js')]);
}
function treeStats(table,pid) {
  const rows = table.split('\n').map(line=>line.trim().split(/\s+/).map(Number));
  const ids = new Set([pid]);
  let size;
  do {
    size=ids.size;
    for (const [id,parent] of rows) if (ids.has(parent)) ids.add(id);
  } while (size!==ids.size);
  let cpu=0,rss=0;
  for (const [id,,pct,kb] of rows) if (ids.has(id)) { cpu+=pct; rss+=kb; }
  return {processes:ids.size,cpuPercent:Math.round(cpu*10)/10,rssMiB:Math.round(rss/1024)};
}
function traffic(table) {
  let rx=0,tx=0;
  for (const line of table.split('\n')) {
    const parts=line.trim().split(/\s+/);
    if (!/^en\d+$/.test(parts[0]) || !parts[2]?.startsWith('<Link#')) continue;
    rx+=Number(parts.at(-5))||0; tx+=Number(parts.at(-2))||0;
  }
  return {rx,tx};
}
function serve(c) {
  const env={HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:os.tmpdir(),USER:os.userInfo().username,
    SATURN_SERVER_URL:c.url,SATURN_SERVER_USERNAME:c.username,SATURN_SERVER_PASSWORD:c.password,
    SATURN_GAME_ROOT:c.game,SATURN_SLOT:'1',SATURN_DIRECT:'0',SATURN_HOST_DIR:path.join(root,'Binaries/Mac')};
  const child=spawn(process.execPath,[path.join(root,agent)],{cwd:root,env,stdio:['ignore','pipe','ignore']});
  const started=Date.now();
  // Keep only fixed event names. Raw lines can contain account or session details.
  let lastEvent='starting', eventAt=started;
  const events=[['Flux du VPS connecté.', 'connected'],['Flux du VPS :','disconnected'],
    ['Recherche acceptée par le VPS','queued'],['Redémarrage du jeu','restarting'],
    ['Démarrage impossible','retrying'],['la carte se charge','loading'],
    ['hôte lancé pour','hosting'],['arguments remis','hosting'],['Partie annulée','cancelled']];
  require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
    const hit=events.find(([marker])=>line.includes(marker));
    if(hit) {lastEvent=hit[1];eventAt=Date.now();}
  });
  const status=(state,extra={})=>write(path.join(base,'status.json'),JSON.stringify({started,at:Date.now(),state,lastEvent,eventAt,pid:child.pid,...extra}));
  function sample() {
    try {
      status('agent-running',{...treeStats(run('/bin/ps',['-axo','pid=,ppid=,%cpu=,rss=']),child.pid),
        swap:run('/usr/sbin/sysctl',['-n','vm.swapusage']),hostNetworkBytes:traffic(run('/usr/sbin/netstat',['-ibn']))});
    } catch { status('metrics-unavailable'); }
  }
  child.once('spawn',sample);
  const timer=setInterval(sample,30000);
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig,()=>child.kill('SIGTERM'));
  child.once('error',()=>{clearInterval(timer);status('spawn-failed');process.exitCode=1;});
  child.once('exit',(code,signal)=>{clearInterval(timer);status('exited',{code,signal});process.exitCode=code??1;});
}
function switchTo(dir) {
  const tmp=current+'.'+randomUUID();
  fs.symlinkSync(dir,tmp); fs.renameSync(tmp,current);
}
function main([action,url,username,game]) {
  process.umask(0o077);
  if (process.getuid()===0) throw Error('Utiliser le compte Mac dédié sans sudo');
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  const st=fs.lstatSync(base);
  if (!st.isDirectory() || st.uid!==process.getuid() || (st.mode&0o077)) throw Error('Dossier privé requis');
  if (action==='status') {
    const s=JSON.parse(fs.readFileSync(path.join(base,'status.json'),'utf8'));
    return console.log({...s,stale:Date.now()-s.at>90000,autostart:fs.existsSync(plist)});
  }
  if (action==='serve') {
    const c=read();preflight(root,c);return serve(c);
  }
  if (action==='stop') {
    run('/bin/launchctl',['bootout',domain+'/'+label]);
    fs.renameSync(plist,path.join(base,'disabled.plist')); return;
  }
  if (action==='check') return preflight(root,read());
  if (!['configure','install','rollback','start'].includes(action)) throw Error('configure | check | install | start | stop | status | rollback');
  if (fs.existsSync(plist)) throw Error('Arrêter le service avant modification');
  if (action==='configure') {
    if (process.stdin.isTTY) throw Error('Utiliser configure.command pour la saisie masquée');
    const c=validate({url,username,game,password:fs.readFileSync(0,'utf8').replace(/\r?\n$/,'')});
    preflight(root,c);write(config,JSON.stringify(c));return;
  }
  const c=read();
  if (action==='start') {
    preflight(current,c);
    fs.mkdirSync(path.dirname(plist),{recursive:true});
    const xml=execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify(definition(current,process.execPath))});
    write(plist,xml);
    try {run('/bin/launchctl',['bootstrap',domain,plist]);}
    catch(e){fs.renameSync(plist,path.join(base,'disabled.plist'));throw e;}
    return;
  }
  const previous=path.join(base,'previous');
  const next=action==='rollback'?fs.readFileSync(previous,'utf8'):root;
  preflight(next,c);
  if (fs.existsSync(current)) {
    const old=fs.realpathSync(current);
    if (old===next) return;
    write(previous,old);
  }
  switchTo(next);
}
if (require.main===module) {
  try { main(process.argv.slice(2)); }
  catch(e) {console.error(e.code==='ERR_INVALID_URL'?'URL invalide':e.message);process.exitCode=1;}
}
module.exports={validate,definition,treeStats,traffic,preflight};
