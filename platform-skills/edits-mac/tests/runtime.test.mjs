import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { readAgentSkillSourceMetadata, stripAgentSkillCatalogMetadata } from '../../tools/skill-source-metadata.mjs';
import { normalizeCatalogRequirements } from '../../tools/catalog-requirements.mjs';

// Exercise only files actually shipped in the artifact, including the native
// helper. Never import host state, real projects or personal accounts in CI.
const source = fileURLToPath(new URL('../', import.meta.url));
const build = buildRuntimePackage(source);
const dir = await mkdtemp(join(tmpdir(), 'edits-test-'));
after(() => rm(dir, {recursive:true, force:true}));
for (const file of JSON.parse(build.packageBytes).files)
  await writeFile(join(dir,file.path), Buffer.from(file.contentBase64,'base64'), {mode:file.mode});
const url = file => pathToFileURL(join(dir,file)).href;
const { execute } = await import(url('edits.mjs'));
const { configure, parseCommand, storage } = await import(url('connect.mjs'));
const { connect, Fault } = await import(url('mcp.mjs'));
const { projectResult } = await import(url('media.mjs'));
const automation = await readFile(join(dir,'automation.js'),'utf8');
const guide = await readFile(join(source, 'SKILL.md'), 'utf8');
await writeFile(join(dir,'input.mjs'),
  'export async function readSkillInput(s){let text="";for await(const c of s)text+=c;return JSON.parse(text)}');
const typed = (name, input, deps={}) => execute([name,'--input-stdin'], {
  env:{TRELIO_EXECUTION_SESSION_MODULE_URL:url('input.mjs')},
  stream:Readable.from([JSON.stringify(input)]), ...deps,
});
const token = randomUUID();
const vault = {read:async () => ({token,port:12345})};
const platform = 'darwin';

test('release, budget, CLI and signed input agree', async () => {
  assert.equal(build.skillId,'edits-mac');
  const info = JSON.parse(execFileSync(process.execPath,[join(dir,'edits.mjs'),'commands']));
  assert.equal(info.runtimeVersion,build.runtimeVersion);
  assert.equal(info.skillId,build.skillId);
  const policy = JSON.parse(await readFile(join(dir,'trelio-skill-input.json')));
  assert.equal(policy.schemaVersion,2);
  assert.deepEqual(policy.commands.map(c => c.prefix[0]).sort(), ['call','describe','frames','plan','probe']);
  assert.equal(JSON.parse(await readFile(join(dir,'trelio-execution-resource.json'))).scope,'device');
  assert.equal(readAgentSkillSourceMetadata(guide,build.skillId).title,'Edits на Mac');
  assert.ok(Buffer.byteLength(stripAgentSkillCatalogMetadata(guide).trim()) <= 16384);
  normalizeCatalogRequirements(JSON.parse(await readFile(join(source,'catalog-requirements.json'))));
  await assert.rejects(execute(['call','{}']), /typed_input_required/);
  await assert.rejects(execute(['doctor'],{platform:'linux'}), /mac_required/);
  await assert.rejects(execute(['configure','--token','synthetic'],{platform,vault}),/invalid_arguments/);
  await assert.rejects(execute(['configure','--port','50100'],{platform,vault}),/invalid_arguments/);
  assert.ok(!info.commands.configure.includes('--port'));
  assert.doesNotMatch(guide, /--port|127\.0\.0\.1:N|Форму открывает сам человек/);
});

test('cut plan uses source time for speech and timeline time for joins', async () => {
  const p = await typed('plan',{clips:[
    {source:'A',start:1,end:2.2,speech:[[1,1.9],[2,3]]},
    {source:'B',start:10.1,end:13.4,speech:[[9.9,10.2]]}],targetSeconds:4});
  assert.equal(p.durationSeconds,4.5);
  assert.equal(p.overSeconds,0.5);
  assert.equal(p.timeline[1].timelineStart,1.2);
  assert.deepEqual(p.timeline.map(c => c.speechCuts), [[[2,3]],[[9.9,10.2]]]);
  await assert.rejects(typed('plan',{clips:[{source:'C',start:1,end:1}]}),/invalid_clip/);
  await assert.rejects(typed('plan',{clips:[{source:'C',start:1,end:2,speech:1}]}),/invalid_speech/);
  await assert.rejects(typed('frames',{path:'relative.mov',times:[0]},{platform}),/local_video_required/);
});

// JXA is simulated at the native boundary. Tests must never launch a GUI,
// cause a permission dialog, or toggle a real editor on a developer's Mac.
function simulate({count=1, trusted=true, settings=true, copies=1, state=0, writable=true, ignored=false}={}) {
  const writes = [];
  const list = a => ({count:a.length,objectAtIndex:i=>a[i]});
  const toggle = {AXRole:'AXCheckBox',AXDescription:'Enable Automation Server',AXValue:state};
  const app = {AXWindows:list([{AXRole:'AXWindow',AXTitle:settings?'Settings':'Video',
    AXChildren:list([{AXRole:'AXGroup', AXChildren:list([
      {AXRole:'AXTextField'}, {AXRole:'AXSwitch',AXTitle:'Unrelated'}, ...Array(copies).fill(toggle)])}])}])};
  const $ = Object.assign(x=>x,{
    NSRunningApplication:{runningApplicationsWithBundleIdentifier(id){
      assert.equal(id,'com.burbn.basel.mac'); return {count,firstObject:{processIdentifier:10}};
    }},
    AXIsProcessTrusted:()=>trusted, AXUIElementCreateApplication:()=>app,
    AXUIElementCopyAttributeValue(el,key,out){
      assert.ok(key !== 'AXValue' || el === toggle);
      if (!(key in el)) return -1;
      out[0]=el[key]; return 0;
    },
    AXUIElementIsAttributeSettable(el,key,out){out[0]=writable;return 0},
    AXUIElementSetAttributeValue(el,key,value){
      assert.equal(el,toggle); writes.push([key,value]); if(!ignored) el[key]=value; return 0;
    },
  });
  const status = vm.runInNewContext(automation+'\nrun()', {
    $,Ref:()=>[],ObjC:{import(){},castRefToObject:x=>x,unwrap:x=>x},
  });
  return [status,writes];
}

test('only pairing may open the system browser, no simulated input or blind toggle', async () => {
  assert.match(guide,/Не перехватывай фокус/);
  for (const file of ['automation.js','connect.mjs','media.mjs','edits.mjs','media.swift']) {
    const code = await readFile(join(dir,file),'utf8');
    if (file !== 'connect.mjs') assert.doesNotMatch(code, /openBrowser/);
    assert.doesNotMatch(code,/\.activate\(|\.frontmost\b|AXUIElementPerformAction|AXIsProcessTrustedWithOptions|AXFocused|AXRaise|CGEvent|System Events|NSPasteboard|pbpaste|pbcopy|\/usr\/bin\/open|\.launchApplication|autofocus:\s*true/i);
  }
  assert.deepEqual(simulate(),['enabled',[['AXValue',1]]]);
  assert.deepEqual(simulate({state:1}),['already_enabled',[]]);
  assert.deepEqual(simulate({ignored:true}),['verify_switch',[['AXValue',1]]]);
  for (const options of [{state:null},{count:0},{trusted:false},{copies:2},{settings:false},{writable:false}])
    assert.deepEqual(simulate(options)[1],[]);
});

test('ensure changes settings only before initial setup or on refused connection', async () => {
  const client = {tools:new Map([['appState',{}]])};
  let enables=0, attempts=0;
  const enable = async () => {enables++;return 'enabled'};
  const deps = {platform, vault, enable, dial:async()=>client};
  assert.equal((await execute(['ensure'],deps)).ready,true);
  for (const code of ['handshake_failed','access_denied','rpc_failure'])
    await assert.rejects(execute(['ensure'],{...deps,dial:async()=>{throw new Fault(code)}}),new RegExp(code));
  const dial = async () => {if(!attempts++) throw new Fault('server_unavailable'); return client};
  await assert.rejects(execute(['doctor'],{...deps,dial}),/server_unavailable/);
  assert.equal(enables,0);
  attempts=0;
  assert.equal((await execute(['ensure'],{...deps,dial})).ready,true);
  assert.deepEqual([enables,attempts],[1,2]);
  assert.deepEqual(await execute(['ensure'],{...deps,vault:{read:async()=>null}}),
    {ok:false,automation:'enabled',code:'setup_required'});
});

test('check tool discovery and refuse explicit foreground actions before dispatch',async () => {
  let calls=0;
  const deps = {platform,vault,dial:async()=>({
    tools:new Map([['inspect',{name:'inspect'}],['bring_to_front',{}]]),
    invoke:async()=>{calls++;return {content:[]}},
  })};
  assert.deepEqual(await execute(['tools'],deps),{tools:['inspect','bring_to_front']});
  assert.equal((await typed('describe',{name:'inspect'},deps)).name,'inspect');
  await assert.rejects(typed('call',{name:'missing',arguments:{}},deps),/tool_unavailable/);
  await assert.rejects(typed('call',{name:'bring_to_front',arguments:{}},deps),/focus_forbidden/);
  await assert.rejects(typed('call',{name:'inspect',arguments:{options:{activateWindow:true}}},deps),/focus_forbidden/);
  assert.equal(calls,0);
  await typed('call',{name:'inspect',arguments:{activateWindow:false}},deps);
  assert.equal(calls,1);
});

async function fixture(t,handler) {
  const server = createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    assert.equal(req.url,'/mcp');
    assert.equal(req.headers.authorization,'Bearer '+token);
    handler(req,res,JSON.parse(body));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  return {port:server.address().port,token};
}

test('live catalog pagination, session, Unicode SSE, error result and ambiguous edit',async t=>{
  let calls=0;
  const address = await fixture(t,(req,res,{id,method,params})=>{
    const json = result=>JSON.stringify({jsonrpc:'2.0',id,result});
    if(method==='initialize'){
      res.setHeader('Mcp-Session-Id','session');
      return res.end(json({protocolVersion:'2025-06-18'}));
    }
    assert.equal(req.headers['mcp-session-id'],'session');
    assert.equal(req.headers['mcp-protocol-version'],'2025-06-18');
    if(method==='notifications/initialized')return res.writeHead(202).end();
    if(method==='tools/list')return res.end(json({tools:[{name:params.cursor?'revise':'inspect',inputSchema:{type:'object'}}],
      ...(!params.cursor?{nextCursor:'second'}:{})}));
    assert.equal(method,'tools/call');
    calls++;
    if(params.name==='revise')return res.destroy();
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: {"method":"progress"}\r\n\r\n');
    const data = Buffer.from('data: '+json({isError:true,content:[{type:'text',text:'Сцена'}]})+'\r\n\r\n');
    const split = data.indexOf('Сцена')+1;
    res.write(data.subarray(0,split));
    res.write(data.subarray(split));
    // Deliberately keep the event stream open after the final answer.
  });
  const client = await connect(address,2000);
  assert.deepEqual([...client.tools.keys()],['inspect','revise']);
  assert.equal((await client.invoke('inspect',{})).content[0].text,'Сцена');
  await assert.rejects(client.invoke('revise',{}),/outcome_unknown/);
  assert.equal(calls,2);
});

test('authentication failures, malformed replies and redirects are not treated as offline',async t=>{
  for (const [status,reason] of [[401,/access_denied/],[302,/http_failure/],[200,/handshake_failed/]]) {
    let count=0;
    const address = await fixture(t,(_req,res)=>{count++;res.writeHead(status,{Location:'/other'}).end('invalid')});
    await assert.rejects(connect(address),reason);
    assert.equal(count,1);
  }
});

test('preview files and long replies are private, precise and redacted',async t=>{
  const reply=await projectResult({isError:true,content:[{type:'image',mimeType:'image/png',data:'YWJj'},
    {type:'text',text:'x'.repeat(20000)+token}]},token);
  t.after(()=>rm(dirname(reply.resultFile),{recursive:true,force:true}));
  assert.equal(reply.isError,true);
  const raw=await readFile(reply.resultFile,'utf8');
  assert.ok(!raw.includes(token));
  const image=JSON.parse(raw).content[0];
  assert.equal(await readFile(image.path,'utf8'),'abc');
  if(process.platform!=='win32')assert.equal((await stat(image.path)).mode & 0o777,0o600);
});

test('pairing accepts literal data only and keeps company/member bindings separate', async()=>{
  for (const separator of ['\n','']) {
    const paste = 'export METAPILOT_TOKEN="'+token+'"'+separator+'codex mcp add editor --url http://localhost:12345/mcp';
    assert.deepEqual(parseCommand(paste),{port:12345,token});
    assert.deepEqual(parseCommand(paste.replaceAll('"','')),{port:12345,token});
  }
  assert.throws(()=>parseCommand(token),/invalid_command/);
  for (const url of ['http://example.invalid:12345/mcp','http://127.0.0.1:12345/mcp?query']) {
    assert.throws(()=>parseCommand('export METAPILOT_TOKEN='+token+' codex mcp add editor --url '+url),/invalid_command/);
  }
  const keys = new Map();
  const host = {
    getMacosPrivateKeychainValue:(service,key)=>keys.get(service+key),
    setMacosPrivateKeychainValue:(service,key,value)=>keys.set(service+key,value),
    deleteMacosPrivateKeychainValue:(service,key)=>keys.delete(service+key),
  };
  const binding = (company,member)=>storage(host,{TRELIO_SKILL_COMPANY_ID:company,TRELIO_SKILL_MEMBER_ID:member});
  const first=binding('a','one');
  await first.save({port:12345,token});
  assert.equal(await binding('b','one').read(),null);
  assert.equal(await binding('a','two').read(),null);
  assert.equal((await first.read()).port,12345);
  assert.deepEqual(await execute(['disconnect'],{platform,vault:first}),{disconnected:true});
});

// Model a user navigation, never launch a browser. The actual host validates
// action paths, so catch incompatible forms before the first real login.
function visit(url,body,site='same-origin'){
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:body?'POST':'GET',headers:{
      'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document','Sec-Fetch-Site':site,
      ...(body?{Origin:new URL(url).origin,'Content-Type':'application/x-www-form-urlencoded'}:{}),
    }},async res=>{
      let data='';for await(const chunk of res)data+=chunk;
      resolve({status:res.statusCode,data});
    });
    req.on('error',reject);
    req.end(body?.toString());
  });
}
const renderer = {
  renderLocalFormPage(spec){
    assert.match(spec.form.action,/^\/[a-z][a-z0-9/-]{0,80}$/);
    const fields=spec.sections.flatMap(section=>section.fields??[]);
    assert.equal(fields[0].type,'password');
    assert.match(JSON.stringify(spec.sections), /Если браузер предложит сохранить данные, выберите «Нет, спасибо»/);
    assert.ok(fields.every(f=>f.required && !Object.hasOwn(f,'value')));
    return JSON.stringify({...spec.form,fields:fields.map(f=>[f.name,f.label]),error:spec.notice?.text});
  },renderLocalFormMessage:()=> 'done',
};
// Exercise the production browser handoff while keeping real windows out
// of the test suite. Only the fake host sees the one-time address.
async function pair(vault, {openBrowser, ...options}) {
  let launches=0;
  const host={...renderer, async openBrowser(...args) {
    assert.equal(++launches,1);
    assert.equal(args.length,1);
    assert.match(args[0],/^http:\/\/127\.0\.0\.1:\d+\/setup\/[0-9a-f]{48}$/);
    return openBrowser(args[0]);
  }};
  try { return await configure(host,vault,options); }
  finally { assert.equal(launches,1); }
}

test('the trusted opener owns navigation, errors close the listener without revealing the URL',async()=>{
  let target;
  const vault={save:()=>assert.fail('unexpected write')};
  const failure = () => Object.assign(new Error(target),{code:'BROWSER_OPEN_FAILED'});
  await assert.rejects(pair(vault,{openBrowser:async url=>{target=url;throw failure()}}),
    error=>error instanceof Fault && error.message==='setup_browser_unavailable');
  await assert.rejects(visit(target),{code:'ECONNREFUSED'});
  // A late acknowledgement failure cannot discard a cancellation.
  const result=await pair(vault,{async openBrowser(url){
    const {nonce,action}=JSON.parse((await visit(url,undefined,'none')).data);
    await visit(new URL(action,url),new URLSearchParams({nonce,decision:'cancel'}));
    throw failure();
  }});
  assert.deepEqual(result,{configured:false,cancelled:true});
});

test('command screen has one field, rejects a bare key and never guesses the mode',async()=>{
  let saved, checks=0;
  const result=await pair({save:value=>{saved=value}},{
    verify:async()=>{checks++;return {tools:new Map([['inspect',{}]])}},
    async openBrowser(url){
      const page=JSON.parse((await visit(url)).data);
      assert.deepEqual(page.fields,[['command','Команда из Edits']]);
      assert.deepEqual(page.actions.map(a=>a.label),['Подключить','Ввести вручную','Отмена']);
      const target=new URL(page.action,url);
      const form=new URLSearchParams({nonce:page.nonce,decision:'save',command:token});
      const refused=await visit(target,form);
      assert.equal(refused.status,422);
      assert.deepEqual(JSON.parse(refused.data).fields,page.fields);
      assert.ok(!refused.data.includes(token));
      assert.equal(checks,0);
      form.set('command','export METAPILOT_TOKEN='+token+'\ncodex mcp add editor --url http://127.0.0.1:12345/mcp');
      assert.equal((await visit(target,form)).status,200);
    },
  });
  assert.equal(checks,1);
  assert.equal(result.configured,true);
  assert.deepEqual(saved,{token,port:12345});
});

test('manual entry has separate key and URL fields, changing screens never connects', async()=>{
  let saved,checks=0;
  const result=await pair({save:value=>{saved=value}},{
    verify:async value=>{
      checks++;
      if(value.token!==token)throw new Fault('access_denied');
      return {tools:new Map([['inspect',{}]])};
    },
    async openBrowser(url){
      assert.equal((await visit(url,undefined,'cross-site')).status,403);
      const first=JSON.parse((await visit(url,undefined,'none')).data);
      assert.equal((await visit(url,undefined,'none')).status,403);
      const {nonce}=first;
      const select=new URLSearchParams({nonce,decision:'manual',command:token});
      const separate=await visit(new URL(first.action,url),select);
      assert.equal(separate.status,200);
      assert.ok(!separate.data.includes(token));
      const manual=JSON.parse(separate.data);
      assert.deepEqual(manual.fields,[['key','Ключ'],['address','Адрес сервера']]);
      const address=new URL(manual.action,url);
      const back=await visit(address,new URLSearchParams({nonce,decision:'command'}));
      assert.deepEqual(JSON.parse(back.data),first);
      await visit(new URL(first.action,url),select);
      const body=new URLSearchParams({nonce:'invalid',decision:'save',key:token,address:'http://127.0.0.1:12345/mcp'});
      assert.equal((await visit(address,body)).status,403);
      body.set('nonce',nonce);
      assert.equal((await visit(address,body,'cross-site')).status,403);
      assert.equal(checks,0);
      body.set('address','http://example.invalid:12345/mcp');
      const rejected=await visit(address,body);
      assert.equal(rejected.status,422);
      assert.deepEqual(JSON.parse(rejected.data).fields,manual.fields);
      assert.match(JSON.parse(rejected.data).error,/адрес/);
      assert.equal(checks,0);
      body.set('address','http://127.0.0.1:12345/mcp');
      body.set('key',randomUUID());
      assert.equal((await visit(address,body)).status,422);
      assert.equal(saved,undefined);
      body.set('key',token);
      assert.equal((await visit(address,body)).status,200);
    },
  });
  assert.deepEqual(result,{configured:true,toolCount:1});
  assert.equal(checks,2);
  assert.deepEqual(saved,{token,port:12345});
});

test('cancel and expiry leave the previous connection untouched',async()=>{
  const binding={save:()=>assert.fail('unexpected write')};
  assert.deepEqual(await pair(binding,{
    async openBrowser(url){
      const {nonce,action}=JSON.parse((await visit(url)).data);
      await visit(new URL(action,url),new URLSearchParams({nonce,decision:'cancel'}));
    },
  }),{configured:false,cancelled:true});
  await assert.rejects(pair(binding,{openBrowser:async()=>{},lifetime:20}),/setup_expired/);
});

if (process.platform === 'darwin') test('native portrait frames use output time and leave the source intact',async t=>{
  const path=join(dir,'portrait with spaces.mov');
  execFileSync('/usr/bin/xcrun',['swift',join(source,'tests/sample.swift'),path],{timeout:60000});
  const original=await readFile(path);
  const props=await typed('probe',{path});
  assert.deepEqual(props,{durationSeconds:1,width:180,height:320,audioTracks:0});
  const {frames}=await typed('frames',{path,times:[0,0.5,0.9]});
  t.after(()=>rm(dirname(frames[0].path),{recursive:true,force:true}));
  assert.deepEqual(frames.map(frame=>frame.seconds),[0,0.5,0.9]);
  assert.notDeepEqual(await readFile(frames[0].path),await readFile(frames[2].path));
  await assert.rejects(typed('frames',{path,times:[1]}),/time_outside_source/);
  assert.deepEqual(await readFile(path),original);
});
