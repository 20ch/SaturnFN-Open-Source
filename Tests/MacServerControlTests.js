'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const {validate,definition,treeStats,traffic}=require('../Tools/MacServer/control');
const settings={url:'https://staging.example.org',username:'host001',password:'synthetic-test',game:'/tmp/test game'};
test('configuration limits and no production origin',()=>{
  assert.deepEqual(validate(settings),settings);
  for (const url of ['https://saturnfn.invalid','https://www.saturnfn.invalid','https://saturnfn.invalid.','http://other.test',
    'https://127.0.0.1','https://other.test/abc','https://a:b@other.test','https://other.test?x=1'])
    assert.throws(()=>validate({...settings,url}));
  for (const v of [{username:'a b'},{password:''},{game:'relative'},{password:'test\nmore'}])
    assert.throws(()=>validate({...settings,...v}));
});
test('counts only the agent tree even with unordered descendants',()=>{
  assert.deepEqual(treeStats('5 4 50 2048\n1 0 30 1024\n3 1 2 1024\n4 3 1.5 1024',3),
    {processes:3,cpuPercent:53.5,rssMiB:4});
});
test('network totals exclude loopback and IP duplicates',()=>{
  assert.deepEqual(traffic('en0 1500 <Link#7> aa 1 0 512 1 0 89 0\nen0 1500 127 foo 1 0 512 1 0 89 0\nlo0 1500 <Link#1> 1 0 10 1 0 20 0'),
    {rx:512,tx:89});
});
test('macOS accepts launch definition without account or shell',{skip:process.platform!=='darwin'},()=>{
  const d=definition('/Applications/Test & host','/opt/node');
  assert.equal(d.KeepAlive,true);
  assert.deepEqual(d.ProgramArguments,['/opt/node','/Applications/Test & host/Tools/MacServer/control.js','serve']);
  const xml=execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify(d),encoding:'utf8'});
  assert.match(xml,/Test &amp; host/);assert.doesNotMatch(xml,/PASSWORD|SATURN_SERVER|\/bin\/sh/);
});
test('sandbox install, private credentials, update and rollback without launchctl',{skip:process.platform!=='darwin'},t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mac test '));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const base=path.join(home,'Library/Application Support/SaturnHost');
  function fake(file,source) {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    if(source) fs.copyFileSync(source,file); else fs.writeFileSync(file,'module.exports={}');
  }
  fake(path.join(home,'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping'),'/usr/bin/true');
  for(const v of ['v1','v2']) {
    fake(path.join(home,v,'Tools/MacServer/control.js'),require.resolve('../Tools/MacServer/control'));
    fake(path.join(home,v,'Tools/MacServer/agent.js'));
    fake(path.join(home,v,'Tools/Darling/match-server.js'));
    for(const f of ['FortExternalServer','LocalServiceRedirect.dylib','MacReflectProbe']) fake(path.join(home,v,'Binaries/Mac',f),'/usr/bin/true');
  }
  function call(v,...args) {
    const r=spawnSync(process.execPath,[path.join(home,v,'Tools/MacServer/control.js'),...args],
      {env:{HOME:home,PATH:'/usr/bin:/bin'},encoding:'utf8',input:settings.password});
    assert.ok(!(r.stderr+r.stdout).includes(settings.password));
    return r;
  }
  const config=call('v1','configure',settings.url,settings.username,home);
  assert.equal(config.status,0,config.stderr);
  const file=path.join(base,'settings.json');
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  for(const [v,cmd,expected] of [['v1','install','v1'],['v2','install','v2'],['v2','rollback','v1']]){
    const r=call(v,cmd);assert.equal(r.status,0,r.stderr);
    assert.equal(fs.readlinkSync(path.join(base,'current')),fs.realpathSync(path.join(home,expected)));
  }
  fs.chmodSync(file,0o644);
  assert.notEqual(call('v2','check').status,0);
  assert.ok(!fs.existsSync(path.join(home,'Library/LaunchAgents')));
});
