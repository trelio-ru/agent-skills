import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {artifacts, childEnvironment, digest, downloadArtifact, ensureSetup, gigaamV4, installationPlan, modelDirectory, nemotron, performSetup, providerRoot, pythonPath, ready, startSetup, unpackUv, whisper} from '../scripts/bootstrap.mjs';
import {argumentsObject, run, RUNTIME_VERSION} from '../scripts/audio-transcription.mjs';
import {installPythonRuntime, mirrorPythonLock, pythonBuildIndex} from '../scripts/python-install.mjs';
import {atomicJson, privateDirectory} from '../scripts/storage.mjs';
import {buildRuntimePackage} from '../../tools/build-runtime-package.mjs';

const fixtureFile = path.join(providerRoot, '.ci-state.json');
const fixture = fs.existsSync(fixtureFile) ? JSON.parse(fs.readFileSync(fixtureFile)) : null;
const v4Root = fixture && modelDirectory(fixture.root, gigaamV4.model);
const v4Identity = {model: gigaamV4.model, modelRevision: gigaamV4.revision, language: 'ru'};
const temporary = () => privateDirectory(path.join(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'trelio-audio-test-')), 'private'));
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const artifact = value => ({url: 'https://cdn.chatwm.opensmodel.sberdevices.ru/GigaAM/synthetic.bin', bytes: value.length, sha256: digest(value)});

function prepareSpokenFixture(target) {
  // Keep the SAME public upstream speech and checksum used by the original
  // native gate. Bundling these small development-only bytes removes an
  // unrelated CDN/TLS dependency without substituting synthetic inference,
  // shortening the sample, relaxing assertions or shipping audio in a skill.
  const sample=JSON.parse(fs.readFileSync(path.join(providerRoot,'development/fixture.json')));
  assert.equal(sample.localFile,'public-example.wav');
  const source=path.join(providerRoot,'development',sample.localFile),stat=fs.lstatSync(source);
  assert.ok(stat.isFile()&&!stat.isSymbolicLink());assert.equal(stat.size,sample.bytes);
  const bytes=fs.readFileSync(source);assert.equal(digest(bytes),sample.sha256);
  fs.writeFileSync(target,bytes,{flag:'wx',mode:0o600});
  return sample;
}

test('development speech is the complete already-pinned upstream fixture and stays outside the package',t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  const sample=prepareSpokenFixture(path.join(root,'original.wav'));
  assert.equal(sample.bytes,361324);
  assert.equal(sample.sha256,'d8aaaa18a5098d7c6de0595ae7ac1e64cacd0d4022af3595213bdaf23be77e69');
  const release=JSON.parse(fs.readFileSync(path.join(providerRoot,'release.json')));
  assert.ok(release.runtime.files.every(file=>!file.source.startsWith('development/')));
});

test('doctor/plan cannot download or create a cache; stale approval fails closed', async () => {
  const parent = temporary(), root = path.join(parent, 'new-cache');
  const doctor = await run(['doctor'], {root});
  assert.equal(doctor.ready, false);
  assert.equal(doctor.consentRequired, false);
  assert.equal(doctor.automaticSetupAvailable, true);
  assert.equal(fs.existsSync(root), false);
  assert.equal((await run(['setup'], {root})).downloadPlan.planHash, doctor.downloadPlan.planHash);
  await assert.rejects(run(['setup', '--approve', 'wrong'], {root}), /AUDIO_DOWNLOAD_CONSENT_REQUIRED/u);
  assert.equal(fs.existsSync(root), false);
  assert.notEqual(installationPlan(root).planHash, installationPlan(path.join(parent, 'different')).planHash);
  fs.rmSync(parent, {recursive: true});
});

test('unconsented internal installation cannot perform network IO', async () => {
  const root = temporary();
  await assert.rejects(performSetup(installationPlan(root).planHash, root), /AUDIO_DOWNLOAD_CONSENT_REQUIRED/u);
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmSync(root, {recursive: true});
});

test('automatic setup records a single exact request, never human consent, and preserves unknown/failure',t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let starts=0;
  const launcher=(executable,args,options)=>{
    starts++;assert.equal(executable,process.execPath);
    assert.equal(args[1],'__setup');assert.equal(args[2],installationPlan(root).planHash);
    assert.equal(options.shell,false);assert.equal(options.env.PRIVATE_TOKEN,undefined);
    const child=new EventEmitter();child.pid=process.pid;child.unref=()=>{};return child;
  };
  assert.equal(ensureSetup(root,{launcher}).state,'installing');
  const file=path.join(root,'setup-dispatch.json'),bytes=fs.readFileSync(file);
  const request=JSON.parse(bytes);
  assert.equal(request.reason,'skill-use');assert.equal(request.planHash,installationPlan(root).planHash);
  assert.equal(fs.existsSync(path.join(root,'download-consent.json')),false);
  assert.equal(ensureSetup(root,{launcher}).state,'installing');assert.equal(starts,1);
  assert.deepEqual(fs.readFileSync(file),bytes);
  atomicJson(file,{...request,pid:null});
  assert.equal(ensureSetup(root,{launcher}).state,'unknown');assert.equal(starts,1);
  atomicJson(path.join(root,'setup.json'),{state:'failed',errorCode:'AUDIO_DOWNLOAD_DIGEST_MISMATCH'});
  assert.equal(ensureSetup(root,{launcher}).errorCode,'AUDIO_DOWNLOAD_DIGEST_MISMATCH');
  assert.equal(starts,1,'context polling must not silently retry a failed installation');
  assert.equal(startSetup(installationPlan(root).planHash,root,{launcher}).state,'installing');
  assert.equal(starts,2,'only the explicit diagnosed retry can replace a known failed attempt');
  assert.ok(fs.readdirSync(root).some(name=>name.endsWith('.failed')));
});

test('automatic setup cannot consume a foreign plan or recover an orphan dispatch lock',t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const launcher=()=>{throw Error('MUST_NOT_SPAWN');};
  atomicJson(path.join(root,'setup-dispatch.json'),{schemaVersion:1,requestId:'11111111-2222-4333-8444-555555555555',
    planHash:'0'.repeat(64),reason:'skill-use',requestedAt:new Date().toISOString(),pid:null});
  assert.equal(ensureSetup(root,{launcher}).errorCode,'AUDIO_SETUP_PLAN_CHANGED');
  fs.unlinkSync(path.join(root,'setup-dispatch.json'));
  fs.writeFileSync(path.join(root,'setup-dispatch.lock'),'');
  const past=new Date(Date.now()-11000);fs.utimesSync(path.join(root,'setup-dispatch.lock'),past,past);
  assert.equal(ensureSetup(root,{launcher}).state,'unknown');
  assert.equal(fs.existsSync(path.join(root,'setup-dispatch.lock')),true);
});

test('concurrent native parents dispatch exactly one automatic installer',async t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const fixture=path.join(providerRoot,'tests/setup-dispatch-fixture.mjs');
  const invoke=()=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fixture,root],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],env:childEnvironment(root)});
    let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    child.on('error',reject);child.on('close',code=>code===0?resolve(JSON.parse(stdout)):reject(Error(stderr)));
  });
  const results=await Promise.all([invoke(),invoke(),invoke()]);
  assert.ok(results.every(result=>['installing','unknown'].includes(result.state)));
  assert.equal(fs.readFileSync(path.join(root,'fixture-dispatches'),'utf8').trim().split('\n').length,1);
  assert.equal(fs.existsSync(path.join(root,'download-consent.json')),false);
});

test('invalid ordinary input and old-model resume never trigger first-use preparation',async t=>{
  const root=temporary(),cache=path.join(root,'cache');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  // Legacy decoder hints must never trigger model setup or reach inference.
  await assert.rejects(run(['start','--hints','term'],{root:cache}),/AUDIO_ARGUMENTS_INVALID/u);
  await assert.rejects(run(['start','--input','relative.ogg','--output-dir',path.join(root,'out')],{root:cache}),/AUDIO_INPUT_OR_OUTPUT_INVALID/);
  const job=privateDirectory(path.join(root,'old-job'));
  atomicJson(path.join(job,'job.json'),{schemaVersion:1,model:'old-model',state:'cancelled'});
  await assert.rejects(run(['resume','--job-dir',job],{root:cache}),/AUDIO_JOB_MODEL_MISMATCH/);
  assert.equal(fs.existsSync(cache),false);
});

test('an earlier E2E installation receipt cannot approve the RNNT model download', async () => {
  const root = temporary();
  const current = installationPlan(root);
  const {planHash, ...material} = current;
  // Reconstruct a prior-model plan for this SAME device directory. Its valid
  // digest is not consent to the different bytes in the current signed plan.
  const previousHash = digest(JSON.stringify({...material, model: 'v3_e2e_rnnt', models: [
    {name: 'v3_e2e_rnnt.ckpt',
      url: 'https://cdn.chatwm.opensmodel.sberdevices.ru/GigaAM/v3_e2e_rnnt.ckpt',
      sha256: 'f60c62fe45902d967000770a12f260de7c5ac4d4b8e5e852f1df8c548e3958b5', bytes: 448929252},
    {name: 'v3_e2e_rnnt_tokenizer.model',
      url: 'https://cdn.chatwm.opensmodel.sberdevices.ru/GigaAM/v3_e2e_rnnt_tokenizer.model',
      sha256: '828c12c991019eef952a960661f25a92d6ad279591e2ea466b4aeddf1d20a18a', bytes: 255336},
  ]}));
  atomicJson(path.join(root, 'installed.json'), {planHash: previousHash, model: 'v3_e2e_rnnt'});
  atomicJson(path.join(root, 'download-consent.json'), {planHash: previousHash});
  const doctor = await run(['doctor', '--model', artifacts.model], {root});
  assert.equal(doctor.ready, false);
  assert.equal(doctor.model, 'v3_rnnt');
  assert.equal(doctor.consentRequired, false);
  assert.equal(doctor.downloadPlan.models.length, 1);
  assert.equal(doctor.downloadPlan.models[0].name, 'v3_rnnt.ckpt');
  assert.equal(doctor.downloadPlan.planHash, planHash);
  assert.notEqual(previousHash, planHash);
  await assert.rejects(performSetup(previousHash, root), /AUDIO_DOWNLOAD_CONSENT_REQUIRED/u);
  assert.equal(fs.existsSync(path.join(root, 'setup.lock')), false);
  assert.equal(fs.existsSync(path.join(root, 'downloads')), false);
  fs.rmSync(root, {recursive: true});
});

test('completed E2E results stay readable through status without the new model installed', async () => {
  const root = temporary();
  const job = {schemaVersion: 1, model: 'v3_e2e_rnnt', state: 'completed',
    segments: [{text: 'Старые слова.'}], processedSamples: 16000, totalSeconds: 1};
  atomicJson(path.join(root, 'job.json'), job);
  const before = fs.readFileSync(path.join(root, 'job.json'));
  const status = await run(['status', '--job-dir', root]);
  assert.equal(status.model, 'v3_e2e_rnnt');
  assert.equal(status.state, 'completed');
  assert.equal(status.files.length, 3);
  assert.match(status.completionGuidance, /If the user identified.*meeting or call.*complete transcript.txt before replying/u);
  assert.match(status.completionGuidance, /Honor transcription-only, analysis-only, read-only and do-not-save requests/u);
  assert.deepEqual(fs.readFileSync(path.join(root, 'job.json')), before);
  assert.equal(fs.existsSync(path.join(root, 'launch.json')), false);
  fs.rmSync(root, {recursive: true});
});

test('download resumes exact bytes, then verifies the entire artifact', async () => {
  const root = temporary(), target = path.join(root, 'artifact');
  const value = Buffer.from('abcdef');
  fs.writeFileSync(target + '.part', 'abc');
  let calls = 0;
  await downloadArtifact(artifact(value), target, {fetcher: async (url, options) => {
    calls++;
    assert.equal(options.headers.Range, 'bytes=3-');
    return new Response('def', {status: 206, headers: {'content-range': 'bytes 3-5/6'}});
  }});
  assert.equal(fs.readFileSync(target).toString(), 'abcdef');
  await downloadArtifact(artifact(value), target, {fetcher: () => {throw Error('cached artifact must not use network');}});
  assert.equal(calls, 1);
  fs.rmSync(root, {recursive: true});
});

test('transient transport/server errors receive three safe attempts, without integrity retry', async () => {
  const root = temporary(), target = path.join(root, 'artifact');
  let calls = 0;
  await downloadArtifact(artifact(Buffer.from('abc')), target, {retryDelays: [0, 0], fetcher: async () => {
    calls++;
    if (calls === 1) throw new TypeError('synthetic transport failure');
    return calls === 2 ? new Response(null, {status: 503}) : new Response('abc');
  }});
  assert.equal(calls, 3);
  fs.rmSync(root, {recursive: true});
});

const resetOutput = (host = 'files.pythonhosted.org') => [
  'error: Failed to download a dependency',
  `  cause: Failed to fetch: https://${host}/fixture.whl`,
  '  cause: client error (Connect)',
  '  cause: Connection reset by peer (os error 54)',
].join('\n');

test('uv refusal, integrity failures and unknown child exit never open the recovery route', async () => {
  for (const result of [
    {status: 0},
    {status: null, stderr: resetOutput(), error: Error('killed')},
    {status: 2, stderr: resetOutput('files.pythonhosted.org.invalid')},
    {status: 2, stderr: resetOutput() + '\nHash mismatch'},
    {status: 2, stderr: resetOutput() + '\nunknown certificate issuer'},
    {status: 2, stderr: resetOutput() + '\n403 Client Error'},
  ]) {
    let launches = 0;
    assert.equal(await installPythonRuntime('exact-uv', [], {}, {
      launch: async () => { launches++; return result; },
      lockPath: '/mirror-must-not-read-this-file',
    }), result);
    assert.equal(launches, 1);
  }
});

test('a frozen setup retries with identical hashes from Trelio and restores the original lock', async t => {
  const directory = temporary(); t.after(() => fs.rmSync(directory, {recursive: true}));
  const lockPath = path.join(directory, 'uv.lock');
  const hash = 'a'.repeat(64);
  const lock = `version = 1\nsource = { registry = "https://pypi.org/simple" }\nsdist = { url = "https://files.pythonhosted.org/packages/a%2Bb.tar.gz", hash = "sha256:${hash}", size = 1 }\n`;
  fs.writeFileSync(lockPath, lock);
  let count = 0;
  assert.equal((await installPythonRuntime('uv', ['sync', '--frozen'], {}, {lockPath,
    launch: async (_program, _args, childEnv) => {
      if (++count === 1) return {status: 2, stderr: resetOutput()};
      assert.equal(childEnv.UV_DEFAULT_INDEX, pythonBuildIndex);
      assert.equal(fs.readFileSync(lockPath, 'utf8'), lock.replace('https://files.pythonhosted.org/packages/',
        `https://trelio.ru/media/dependency-artifacts/python/sha256/${hash}/`));
      return {status: 0};
    },
  })).status, 0);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), lock);
  assert.equal(count, 2);
  assert.throws(() => mirrorPythonLock(lock.replace('files.pythonhosted.org', 'files.pythonhosted.org.example')),
    /AUDIO_DEPENDENCY_ORIGIN_DENIED/u);
});

test('the signed GigaAM-v4 mirror is opened only after upstream unavailability', async t => {
  const root = temporary(); t.after(() => fs.rmSync(root, {recursive: true}));
  const model = gigaamV4.models[0], mirror = model.fallbackUrls[0], requested = [];
  await assert.rejects(downloadArtifact(model, path.join(root, model.name), {
    retryDelays: [],
    fetcher: async url => {
      requested.push(url.href);
      return new Response(null, {status: url.href === model.url ? 404 : 403});
    },
  }), /AUDIO_DOWNLOAD_FAILED/u);
  assert.deepEqual(requested, [model.url, mirror]);
  requested.length = 0;
  await assert.rejects(downloadArtifact(model, path.join(root, model.name), {
    fetcher: async url => {
      requested.push(url.href);
      return new Response(null, {status: 302, headers: {location: mirror}});
    },
  }), /AUDIO_DOWNLOAD_ORIGIN_DENIED/u);
  assert.deepEqual(requested, [model.url]);
});

const withMirror = value => ({...artifact(value), fallbackUrls: [
  `https://trelio.ru/media/model-artifacts/gigaam/${digest(value)}/v3_rnnt.ckpt`,
]});

test('unavailable official TLS falls back to the byte-identical Trelio model; a valid cache needs no network', async t => {
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  const bytes=Buffer.from('synthetic pinned checkpoint'),selected=withMirror(bytes),target=path.join(root,'model'),calls=[];
  await downloadArtifact(selected,target,{retryDelays:[],fetcher:async url=>{
    calls.push(String(url));
    if(calls.length===1)throw new TypeError('synthetic expired certificate',{cause:{code:'CERT_HAS_EXPIRED'}});
    return new Response(bytes);
  }});
  assert.deepEqual(calls,[selected.url,selected.fallbackUrls[0]]);
  assert.deepEqual(fs.readFileSync(target),bytes);
  await downloadArtifact(selected,target,{fetcher:()=>{throw Error('a verified cache must not contact either server');}});
});

test('mirror resume shares the original deadline across bounded retries and still verifies the full file',async t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  const bytes=Buffer.from('abcdef'),selected=withMirror(bytes),target=path.join(root,'model'),signals=[];let calls=0;
  fs.writeFileSync(target+'.part','abc');
  await downloadArtifact(selected,target,{retryDelays:[0,0],fetcher:async(url,options)=>{
    calls++;signals.push(options.signal);assert.equal(options.headers.Range,'bytes=3-');
    if(String(url)===selected.url)return new Response(null,{status:503});
    return new Response('def',{status:206,headers:{'content-range':'bytes 3-5/6'}});
  }});
  assert.equal(calls,4);assert.ok(signals.every(signal=>signal===signals[0]));
  assert.deepEqual(fs.readFileSync(target),bytes);
});

test('integrity, range, size, origin and authorization failures never switch to a mirror',async t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  for(const [kind,response,code] of [
    ['digest',()=>new Response('xxxxxx'),/DIGEST_MISMATCH/u],
    ['size',()=>new Response('abcdefg'),/TOO_LARGE/u],
    ['range',()=>new Response('def',{status:206,headers:{'content-range':'bytes 0-2/6'}}),/RANGE_INVALID/u],
    ['origin',()=>new Response(null,{status:302,headers:{location:'https://untrusted.invalid/model'}}),/ORIGIN_DENIED/u],
    ['authorization',()=>new Response(null,{status:403}),/DOWNLOAD_FAILED/u],
  ]){
    const target=path.join(root,kind);let calls=0;
    if(kind==='range')fs.writeFileSync(target+'.part','abc');
    await assert.rejects(downloadArtifact(withMirror(Buffer.from('abcdef')),target,{retryDelays:[],fetcher:async()=>{calls++;return response();}}),code);
    assert.equal(calls,1,kind);assert.equal(fs.existsSync(target),false);
  }
});

test('only the signed digest-addressed HTTPS model mirror is admitted before any request',async t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  const selected=withMirror(Buffer.from('abc'));
  for(const url of [selected.fallbackUrls[0].replace('https:','http:'),selected.fallbackUrls[0]+'?override=1',
    selected.fallbackUrls[0].replace(selected.sha256,'0'.repeat(64)),
    'https://trelio.ru/api/private','https://other.invalid/model']){
    let calls=0;
    await assert.rejects(downloadArtifact({...selected,fallbackUrls:[url]},path.join(root,'model'),{
      fetcher:()=>{calls++;throw Error('invalid mirror must fail before network');}}),/AUDIO_DOWNLOAD_ORIGIN_DENIED/u);
    assert.equal(calls,0);
  }
});

test('adding only a model mirror preserves a completed exact installation, not permission for a new setup',async t=>{
  const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true}));
  for (const model of [artifacts.model, gigaamV4.model]) {
    const directory = privateDirectory(path.join(root,model));
    const {planHash,dependencyMirror,...material}=installationPlan(directory,model);
    assert.ok(material.models[0].fallbackUrls?.length);
    const oldMaterial={...material,models:material.models.map(({fallbackUrls,...model})=>model),
      sources:material.sources.filter(source=>source!=='trelio.ru')};
    const oldHash=digest(JSON.stringify(oldMaterial));assert.notEqual(oldHash,planHash);
    // Readiness checks identity and file presence. Real inference never loads
    // this sparse fixture and separately verifies the genuine complete digest.
    fs.mkdirSync(path.dirname(pythonPath(directory)),{recursive:true});fs.writeFileSync(pythonPath(directory),'');
    fs.mkdirSync(path.join(directory,'models'));
    for(const item of material.models){
      const file=path.join(directory,'models',item.name);
      fs.writeFileSync(file,'');fs.truncateSync(file,item.bytes);
    }
    atomicJson(path.join(directory,'installed.json'),{planHash:oldHash,model});
    const before=fs.readFileSync(path.join(directory,'installed.json'));
    assert.equal(ready(directory,model),true);
    assert.deepEqual(fs.readFileSync(path.join(directory,'installed.json')),before);
    atomicJson(path.join(directory,'installed.json'),{planHash:digest(JSON.stringify(material)),model});
    assert.equal(ready(directory,model),true);
    atomicJson(path.join(directory,'download-consent.json'),{planHash:oldHash});
    await assert.rejects(performSetup(oldHash,directory,{model}),/AUDIO_DOWNLOAD_CONSENT_REQUIRED/u);
    assert.equal(fs.existsSync(path.join(directory,'setup.lock')),false);
  }
});

test('a worker that dies before its first checkpoint is reported as interrupted', async () => {
  const root = privateDirectory(temporary());
  atomicJson(path.join(root, 'job.json'), {schemaVersion: 1, model: artifacts.model, state: 'queued', runId: 'fixture', segments: []});
  atomicJson(path.join(root, 'launch.json'), {runId: 'fixture', pid: null, startedAt: Date.now() - 60000});
  const status = await run(['status', '--job-dir', root]);
  assert.equal(status.state, 'interrupted');
  assert.equal(status.completionGuidance, undefined, 'an incomplete job cannot trigger a handoff');
  fs.rmSync(root, {recursive: true});
});

test('a same-run terminal snapshot published during the PID probe takes precedence', async t => {
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const file = path.join(root, 'job.json');
  const active = {schemaVersion: 1, id: 'fixture-job', runId: 'fixture-run', ...v4Identity,
    state: 'transcribing', pid: 4321, processedSamples: 16000, segments: [{}]};
  atomicJson(file, active);
  const probe = t.mock.method(process, 'kill', () => {
    // Both operations are individually valid: start status from the old
    // snapshot, then observe the process exit after a durable terminal save.
    atomicJson(file, {...active, state: 'completed', totalSeconds: 1});
    throw Error('ESRCH');
  });
  const status = await run(['status', '--job-dir', root]);
  assert.deepEqual(probe.mock.calls.map(call => call.arguments), [[active.pid, 0]]);
  assert.equal(status.state, 'completed');
  assert.equal(status.totalSeconds, 1);
  assert.equal(status.files.length, 3);
});

test('wrong range, wrong checksum, oversize and untrusted redirect never become usable artifacts', async () => {
  const root = temporary();
  for (const [name, response, expected] of [
    ['range', () => new Response('def', {status: 206, headers: {'content-range': 'bytes 0-2/6'}}), /AUDIO_DOWNLOAD_RANGE_INVALID/u],
    ['digest', () => new Response('xxxxxx'), /AUDIO_DOWNLOAD_DIGEST_MISMATCH/u],
    ['oversize', () => new Response('abcdefg'), /AUDIO_DOWNLOAD_TOO_LARGE/u],
    ['origin', () => new Response(null, {status: 302, headers: {location: 'http://127.0.0.1/private'}}), /AUDIO_DOWNLOAD_ORIGIN_DENIED/u],
  ]) {
    const target = path.join(root, name);
    if (name === 'range') fs.writeFileSync(target + '.part', 'abc');
    await assert.rejects(downloadArtifact(artifact(Buffer.from('abcdef')), target, {fetcher: async () => response()}), expected);
    assert.equal(fs.existsSync(target), false);
  }
  fs.rmSync(root, {recursive: true});
});

test('private paths reject symlinks and CLI never accepts network inputs or hidden operations', async t => {
  const root = temporary();
  if (process.platform !== 'win32') {
    fs.symlinkSync(root, path.join(root, 'redirect'));
    assert.throws(() => privateDirectory(path.join(root, 'redirect', 'nested')), /AUDIO_PRIVATE_STORAGE_DENIED/u);
  }
  assert.throws(() => argumentsObject(['__setup']), /AUDIO_COMMAND_INVALID/u);
  assert.throws(() => argumentsObject(['start', '--unknown', 'value']), /AUDIO_ARGUMENTS_INVALID/u);
  assert.throws(() => argumentsObject(['doctor', '--approve', 'yes']), /AUDIO_ARGUMENTS_INVALID/u);
  const env = childEnvironment(root);
  assert.equal(env.PYTHONPATH, undefined);
  assert.equal(env.IMAGEIO_FFMPEG_EXE, undefined);
  assert.equal(env.UV_INDEX_URL, undefined);
  assert.equal(env.PROCESSOR_ARCHITECTURE, process.platform === 'win32' && process.arch === 'x64' ? 'AMD64' : undefined);
  assert.equal(env.PROCESSOR_ARCHITEW6432, undefined);
  fs.rmSync(root, {recursive: true});
});

test('a host-filtered provider reconstructs Windows architecture without inheriting overrides or secrets', () => {
  const root = temporary();
  // Exercise another real Node process: changing the parent's environment or
  // mocking platform.machine() would miss the host -> provider -> child boundary.
  const program = `
    const {childEnvironment} = await import(process.argv[1]);
    const env = childEnvironment(process.argv[2]);
    process.stdout.write(JSON.stringify({architecture: env.PROCESSOR_ARCHITECTURE ?? null,
      wow64: env.PROCESSOR_ARCHITEW6432 ?? null, secret: Object.hasOwn(env, 'PRIVATE_TOKEN'),
      pythonOverride: Object.hasOwn(env, 'PYTHONPATH'), indexOverride: Object.hasOwn(env, 'UV_INDEX_URL')}));
  `;
  for (const fields of [{}, {PROCESSOR_ARCHITECTURE: 'ARM64', PROCESSOR_ARCHITEW6432: 'ARM64'}]) {
    const environment = {...childEnvironment(root), PRIVATE_TOKEN: 'synthetic-secret', PYTHONPATH: 'synthetic-override', UV_INDEX_URL: 'https://invalid.example'};
    delete environment.PROCESSOR_ARCHITECTURE;
    Object.assign(environment, fields);
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program,
      new URL('../scripts/bootstrap.mjs', import.meta.url).href, root],
      {shell: false, env: environment, encoding: 'utf8', timeout: 15000});
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      architecture: process.platform === 'win32' && process.arch === 'x64' ? 'AMD64' : null,
      wow64: null, secret: false, pythonOverride: false, indexOverride: false,
    });
  }
  fs.rmSync(root, {recursive: true});
});

test('Whisper setup and model choice stay separate from the default GigaAM plan', async t => {
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const defaultArgs = ['doctor'];
  const original = await run(defaultArgs, {root});
  const alternate = await run(['doctor', '--model', whisper.model], {root});
  assert.equal(original.model, gigaamV4.model);
  assert.equal(original.downloadPlan.directory, modelDirectory(root, gigaamV4.model));
  assert.equal(alternate.model, whisper.model);
  assert.equal(alternate.downloadPlan.directory, modelDirectory(root, whisper.model));
  assert.notEqual(alternate.downloadPlan.planHash, original.downloadPlan.planHash);
  assert.deepEqual(await run(defaultArgs, {root}), original);
  await assert.rejects(run(['setup', '--model', whisper.model, '--approve', original.downloadPlan.planHash], {root}),
    /AUDIO_DOWNLOAD_CONSENT_REQUIRED/u);
  await assert.rejects(run(['start', '--model', gigaamV4.model, '--language', 'en'], {root}), /AUDIO_LANGUAGE_MODEL_MISMATCH/u);
  await assert.rejects(run(['start', '--language', 'en-US'], {root}), /AUDIO_LANGUAGE_INVALID/u);
  await assert.rejects(run(['start', '--model', artifacts.model], {root}), /AUDIO_MODEL_RESUME_ONLY/u);
  await assert.rejects(run(['start', '--diarization', 'anything-else'], {root}), /AUDIO_DIARIZATION_INVALID/u);
  const job = privateDirectory(path.join(root, 'job'));
  atomicJson(path.join(job, 'job.json'), {schemaVersion: 1, ...v4Identity, modelRevision: 'old-revision', state: 'cancelled'});
  await assert.rejects(run(['resume', '--job-dir', job], {root}), /AUDIO_JOB_MODEL_MISMATCH/u);
  assert.equal(fs.existsSync(path.join(job, 'launch.json')), false);
  atomicJson(path.join(job, 'job.json'), {schemaVersion: 1, model: whisper.model,
    modelRevision: 'old-revision', language: 'auto', state: 'cancelled'});
  await assert.rejects(run(['resume', '--job-dir', job], {root}), /AUDIO_JOB_MODEL_MISMATCH/u);
  assert.equal(fs.existsSync(path.join(job, 'launch.json')), false);
  assert.equal((await run(['status', '--job-dir', job], {root})).model, whisper.model);
  assert.deepEqual(fs.readdirSync(root), ['job'], 'offline previews and invalid requests must not create setup state');
});

test('a failed Nemotron setup completes admission for implicit ASR and stays a failure when required', async t => {
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const asr = modelDirectory(root, gigaamV4.model);
  const plan = installationPlan(asr, gigaamV4.model);
  // Only test admission on the Node entrypoint. A real executable is needed
  // on Windows, where passing an empty .exe to spawn throws EFTYPE. Node exits
  // on the unsupported Python flag without opening the test model or input.
  fs.mkdirSync(path.dirname(pythonPath(asr)), {recursive: true});
  fs.copyFileSync(process.execPath, pythonPath(asr));
  fs.mkdirSync(path.join(asr, 'models'));
  for (const artifact of plan.models) {
    const file = path.join(asr, 'models', artifact.name);
    fs.writeFileSync(file, '');
    fs.truncateSync(file, artifact.bytes);
  }
  atomicJson(path.join(asr, 'installed.json'), {planHash: plan.planHash, model: gigaamV4.model});
  const companion = privateDirectory(modelDirectory(root, nemotron.model));
  const errorCode = 'AUDIO_DOWNLOAD_FAILED';
  atomicJson(path.join(companion, 'setup.json'), {state: 'failed', errorCode});
  const source = path.join(root, 'speech.wav');
  prepareSpokenFixture(source);
  const required = await run(['start', '--input', source, '--output-dir', path.join(root, 'required'),
    '--diarization', nemotron.model], {root});
  assert.equal(required.state, 'failed');
  assert.equal(required.errorCode, errorCode);
  const job = path.join(root, 'default');
  const started = await run(['start', '--input', source, '--output-dir', job], {root});
  assert.equal(started.state, 'queued');
  // Observe the child exit before removing its copied executable on Windows.
  let observed;
  const deadline = Date.now() + 5000;
  do {
    await sleep(50);
    observed = await run(['status', '--job-dir', job], {root});
  } while (observed.state === 'queued' && Date.now() < deadline);
  assert.equal(observed.state, 'interrupted');
  assert.deepEqual(observed.diarization, {model: nemotron.model, state: 'unavailable', errorCode});
  assert.equal(fs.existsSync(path.join(companion, 'setup-dispatch.json')), false);
});

test('pinned Whisper and GigaAM-v4 weights reject redirects out of their distribution origins', async t => {
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const model of [whisper.models.find(item => item.name === 'model.bin'), ...gigaamV4.models]) {
    const requested = [];
    await assert.rejects(downloadArtifact(model, path.join(root, model.name), {
      fetcher: async url => {
        requested.push(url.href);
        return new Response(null, {status: 302, headers: {location: 'https://github.com/unrelated/model.bin'}});
      },
    }), /AUDIO_DOWNLOAD_ORIGIN_DENIED/u);
    assert.deepEqual(requested, [model.url]);
  }
});

test('signed package binds upstream source, inference entrypoints and full guide, without model bytes', () => {
  const built = buildRuntimePackage(providerRoot);
  assert.equal(built.skillId, 'audio-transcription');
  assert.ok(built.packageSizeBytes < 1024 * 1024);
  const bytes = JSON.parse(built.packageBytes);
  assert.equal(bytes.skill.runtimeVersion, RUNTIME_VERSION);
  for (const name of ['scripts/audio-transcription.mjs', 'engine/worker.py', 'engine/uv.lock', 'engine/whisper/uv.lock', 'engine/whisper/pyproject.toml', 'scripts/whisper-artifacts.json', 'references/workflow.md', 'engine/vendor/GigaAM-LICENSE']) assert.ok(bytes.files.some(file => file.path === name), name);
  for (const name of ['engine/native.py', 'engine/adapter.mjs', 'engine/worker-host.mjs', 'scripts/nemotron-artifacts.json']) {
    assert.ok(bytes.files.some(file => file.path === name), name);
  }
  assert.ok(!bytes.files.some(file => /\.(?:ckpt|safetensors|wav|m4a|exe|whl|gguf|dll|dylib)$/u.test(file.path)));
  const upstream = JSON.parse(fs.readFileSync(path.join(providerRoot, 'engine/vendor/origin.json')));
  for (const [name, expected] of Object.entries(upstream.files)) assert.equal(digest(fs.readFileSync(path.join(providerRoot, 'engine/vendor/gigaam', name))), expected);
  for (const name of ['engine/v4/pyproject.toml', 'engine/v4/uv.lock', 'scripts/gigaam-v4-artifacts.json',
    'scripts/python-install.mjs']) assert.ok(bytes.files.some(file => file.path === name), name);
  const source = JSON.parse(fs.readFileSync(path.join(providerRoot, 'development/engine-origin.json')));
  assert.equal(source.sherpa, gigaamV4.sherpa);
  assert.equal(bytes.files.some(f => f.path.startsWith('engine/vendor/v4/')), false);
  for (const [name, expected] of Object.entries(source.files)) {
    const file = bytes.files.find(entry => entry.path === `engine/audio2txt/${name}`);
    assert.equal(digest(Buffer.from(file.contentBase64, 'base64')), expected, name);
  }
});

test('materialized package CLI lists every signed guide page through a symlink before model/cache IO', t => {
  const root = temporary(), directory = path.join(root, 'package');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const built = JSON.parse(buildRuntimePackage(providerRoot).packageBytes);
  for (const file of built.files) {
    const target = path.join(directory, file.path);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, Buffer.from(file.contentBase64, 'base64'));
  }
  // Node resolves the entrypoint module to package/, although argv keeps
  // linked-package/. The child must still dispatch the real guides command.
  const alias = path.join(root, 'linked-package');
  fs.symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, [path.join(alias, 'scripts', 'audio-transcription.mjs'), 'guides'],
    {shell: false, cwd: root, encoding: 'utf8', env: {SystemRoot: process.env.SystemRoot}, timeout: 15000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stderr, '');
  const declaration = JSON.parse(fs.readFileSync(path.join(directory, 'trelio-instruction-guides.json'), 'utf8'));
  assert.deepEqual(declaration, {schemaVersion: 1, files: [
    'references/workflow.md', 'references/workflow-runtime.md', 'references/workflow-source.md',
  ]});
  // The signed index and the catalogue must both lead to the complete guide.
  // Opening the old workflow.md alone would omit setup and source handling.
  const indexText = fs.readFileSync(path.join(directory, declaration.files[0]), 'utf8');
  for (const relative of declaration.files.slice(1)) {
    assert.ok(indexText.includes(`](${path.posix.basename(relative)})`), relative);
  }
  const catalogue = fs.readFileSync(path.join(providerRoot, 'SKILL.md'), 'utf8');
  assert.match(catalogue, /Следующую часть выбирай по\s+`nextCall` или `nextGuidePart` из ответа/u);
  const {guides} = JSON.parse(result.stdout);
  assert.equal(guides.length, declaration.files.length);
  for (const [index, relative] of declaration.files.entries()) {
    const guide = guides[index], expected = path.join(directory, relative);
    const bytes = fs.readFileSync(expected);
    assert.equal(fs.realpathSync(guide.path), fs.realpathSync(expected));
    assert.equal(guide.sha256, digest(bytes));
    assert.equal(guide.bytes, bytes.length);
    assert.ok(bytes.length <= 16 * 1024, relative);
  }
  assert.deepEqual(fs.readdirSync(root).sort(), ['linked-package', 'package']);
});

test('prepared host actually uses a managed Python and official checksum-pinned model', {skip: !fixture && !process.env.CI}, () => {
  assert.ok(fixture, 'CI must run its provider-owned first-install preparation');
  assert.equal(ready(v4Root, gigaamV4.model), true);
  const result = spawnSync(pythonPath(v4Root), ['-I', '-c', 'import sherpa_onnx,onnxruntime,imageio_ffmpeg;print(sherpa_onnx.__version__)'], {env: childEnvironment(v4Root), encoding: 'utf8', shell: false, timeout: 60000});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), gigaamV4.sherpa);
  for (const item of gigaamV4.models) assert.equal(fs.statSync(path.join(v4Root, 'models', item.name)).size, item.bytes);
  const installed=fs.readFileSync(path.join(v4Root,'installed.json'));
  assert.equal(ensureSetup(v4Root,{model:gigaamV4.model,launcher:()=>{throw Error('READY_CACHE_MUST_NOT_LAUNCH');}}).state,'ready');
  assert.deepEqual(fs.readFileSync(path.join(v4Root,'installed.json')),installed);
});

test('native Windows Python gets its machine marker after a real host-filtered Node launch', {skip: process.platform !== 'win32' || !fixture && !process.env.CI}, () => {
  assert.ok(fixture, 'CI must run its provider-owned first-install preparation');
  const environment = childEnvironment(v4Root);
  delete environment.PROCESSOR_ARCHITECTURE;
  // This control demonstrates the actual CPython failure condition instead of
  // matching a source string. Each probe uses a fresh Python process so its
  // platform.uname() cache cannot conceal a missing environment marker.
  const baseline = spawnSync(pythonPath(v4Root), ['-I', '-c', 'import platform;print(platform.machine())'],
    {shell: false, env: environment, encoding: 'utf8', timeout: 15000});
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.equal(baseline.stdout.trim(), '');
  const program = `
    const {spawnSync} = await import('node:child_process');
    const {childEnvironment, pythonPath} = await import(process.argv[1]);
    const root = process.argv[2];
    const result = spawnSync(pythonPath(root), ['-I', '-c', 'import platform;print(platform.machine())'],
      {shell: false, env: childEnvironment(root), encoding: 'utf8', timeout: 15000});
    process.stdout.write(JSON.stringify({status: result.status, machine: result.stdout.trim()}));
  `;
  const repaired = spawnSync(process.execPath, ['--input-type=module', '-e', program,
    new URL('../scripts/bootstrap.mjs', import.meta.url).href, v4Root],
    {shell: false, env: environment, encoding: 'utf8', timeout: 20000});
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.deepEqual(JSON.parse(repaired.stdout), {status: 0, machine: 'AMD64'});
});

test('worker subprocess covers sample preservation, cancellation/resume, corrupt source and OS lock', {skip: !fixture && !process.env.CI, timeout: 120000}, () => {
  assert.ok(fixture);
  const result = spawnSync(pythonPath(v4Root), ['-I', path.join(providerRoot, 'tests/worker_test.py'), process.execPath], {shell: false, env: childEnvironment(v4Root), encoding: 'utf8', timeout: 110000});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /OK/u);
});

test('ordinary audio uses real Nemotron by default with both recognition models', {skip: !fixture && !process.env.CI, timeout: 180000}, async t => {
  assert.ok(fixture, 'CI must prepare the exact official CPU diarizer');
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const russian = path.join(root, 'russian.wav');
  prepareSpokenFixture(russian);
  const english = JSON.parse(fs.readFileSync(path.join(providerRoot, 'development/english-fixture.json')));
  const englishPath = path.join(providerRoot, 'development', english.localFile);
  assert.equal(digest(fs.readFileSync(englishPath)), english.sha256);
  const source = path.join(root, 'Два говорящих.wav');
  // Convert the two immutable public voices to the same PCM grid, then
  // alternate them across ordinary ASR chunk boundaries. No new audio is
  // shipped. There is a known return to speaker 1 late in the recording.
  const combine = `
import importlib.util, subprocess, sys, wave
from pathlib import Path
spec = importlib.util.spec_from_file_location('worker', sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
voices = [subprocess.check_output(worker.ffmpeg_arguments(worker.ffmpeg_executable(), Path(path))) for path in sys.argv[3:]]
with wave.open(sys.argv[2], 'wb') as audio:
    audio.setparams((1, 2, worker.RATE, 0, 'NONE', ''))
    for voice in voices * 2:
        audio.writeframes(voice)
`;
  const made = spawnSync(pythonPath(v4Root), ['-I', '-c', combine, path.join(providerRoot, 'engine/worker.py'), source, russian, englishPath],
    {shell: false, env: childEnvironment(v4Root), encoding: 'utf8'});
  assert.equal(made.status, 0, made.stderr);
  for (const language of ['ru', 'auto']) {
    const directory = path.join(root, language);
    const start = await run(['start', '--input', source, '--output-dir', directory, '--language', language], {root: fixture.root});
    assert.equal(start.state, 'queued');
    let status;
    const deadline = Date.now() + 80000;
    do {
      await sleep(200);
      status = await run(['status', '--job-dir', directory], {root: fixture.root});
    } while (['queued', 'validating', 'loading', 'transcribing', 'diarizing'].includes(status.state) && Date.now() < deadline);
    assert.equal(status.state, 'completed', JSON.stringify(status));
    assert.equal(status.diarization.revision, nemotron.revision);
    const raw = JSON.parse(fs.readFileSync(status.files[2]));
    const speakers = JSON.parse(fs.readFileSync(status.diarization.files[1]));
    assert.equal(raw.complete, true);
    assert.equal(speakers.durationSeconds, raw.durationSeconds);
    assert.ok(speakers.durationSeconds > 25);
    assert.ok(speakers.activity.some(span => span.speaker === 1 && span.startSample > 23 * 16000));
    assert.deepEqual(new Set(speakers.activity.map(span => span.speaker)), new Set([1, 2]));
    assert.ok(speakers.turns.some(turn => turn.speaker === 1));
    assert.ok(speakers.turns.some(turn => turn.speaker === 2));
    const compact = items => items.map(item => item.text.replace(/\s/gu, '')).join('');
    assert.equal(compact(speakers.turns), compact(raw.segments));
    assert.ok(raw.segments.every(segment => !Object.hasOwn(segment, 'words')));
    assert.match(fs.readFileSync(status.diarization.files[0], 'utf8'), /Спикер [12]/u);
  }
});

test('native ready launcher refuses an old-model resume before creating a worker receipt', {skip: !fixture && !process.env.CI}, async () => {
  assert.ok(fixture, 'CI must use its genuinely installed RNNT environment');
  const directory = temporary();
  atomicJson(path.join(directory, 'job.json'), {schemaVersion: 1, model: 'v3_e2e_rnnt',
    state: 'cancelled', runId: 'old-run', processedSamples: 16000,
    segments: [{index: 0, startSample: 0, endSample: 16000, text: 'Сохранённые слова.'}]});
  const before = fs.readFileSync(path.join(directory, 'job.json'));
  await assert.rejects(run(['resume', '--job-dir', directory], {root: fixture.root}), /AUDIO_JOB_MODEL_MISMATCH/u);
  assert.deepEqual(fs.readFileSync(path.join(directory, 'job.json')), before);
  assert.equal(fs.existsSync(path.join(directory, 'launch.json')), false);
  assert.equal(fs.existsSync(path.join(directory, 'cancel.json')), false);
  const status = await run(['status', '--job-dir', directory]);
  assert.equal(status.model, 'v3_e2e_rnnt');
  assert.equal(status.state, 'cancelled');
  fs.rmSync(directory, {recursive: true});
});

test('real official GigaAM processes >25 seconds through async production CLI and creates complete UTF-8 outputs', {skip: !fixture && !process.env.CI, timeout: 180000}, async () => {
  assert.ok(fixture);
  const root = privateDirectory(temporary());
  const samplePath = path.join(root, 'example.wav');
  prepareSpokenFixture(samplePath);
  const source = path.join(root, 'Длинная запись.wav');
  const program = 'import wave,sys; a=wave.open(sys.argv[1],"rb");p=a.getparams();b=a.readframes(a.getnframes());a.close();o=wave.open(sys.argv[2],"wb");o.setparams(p);o.writeframes(b*4);o.close()';
  const made = spawnSync(pythonPath(v4Root), ['-I', '-c', program, samplePath, source], {shell: false, env: childEnvironment(v4Root), encoding: 'utf8'});
  assert.equal(made.status, 0, made.stderr);
  const directory = path.join(root, 'Результат');
  const started = await run(['start', '--input', source, '--output-dir', directory, '--diarization', 'off'], {root: fixture.root});
  assert.equal(started.state, 'queued');
  let status;
  const deadline = Date.now() + 160000;
  do {
    await sleep(200);
    status = await run(['status', '--job-dir', directory], {root: fixture.root});
  } while (['queued', 'validating', 'loading', 'transcribing'].includes(status.state) && Date.now() < deadline);
  assert.equal(status.state, 'completed', JSON.stringify(status));
  assert.ok(status.totalSeconds > 25);
  assert.equal(status.diarization, undefined);
  assert.equal(fs.existsSync(path.join(directory, 'transcript.speakers.txt')), false);
  const output = JSON.parse(fs.readFileSync(path.join(directory, 'transcript.json'), 'utf8'));
  assert.equal(output.complete, true);
  assert.deepEqual({model:output.model,modelRevision:output.modelRevision,language:output.language},v4Identity);
  assert.ok(output.segments.length >= 2);
  assert.match(fs.readFileSync(path.join(directory, 'transcript.txt'), 'utf8'), /[А-Яа-яЁё]{3}/u);
  assert.match(fs.readFileSync(path.join(directory, 'transcript.srt'), 'utf8'), / --> /u);
  fs.rmSync(root, {recursive: true});
});

test('native ordinary ASR decodes the same CAF audio with .caf and .m4a suffixes', {
  skip: !fixture && !process.env.CI, timeout: 120000,
}, async t => {
  assert.ok(fixture);
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const speech = path.join(root, 'speech.wav');
  prepareSpokenFixture(speech);
  const caf = path.join(root, 'Запись.caf');
  const m4a = path.join(root, 'Запись.m4a');
  // Generate CAF from the existing public speech using the shipped FFmpeg.
  // Force the output container, then give identical bytes both suffixes.
  const program = [
    'import runpy, subprocess, sys',
    'ffmpeg = runpy.run_path(sys.argv[1])["ffmpeg_executable"]()',
    'subprocess.run([ffmpeg, "-nostdin", "-loglevel", "error", "-i", sys.argv[2],',
    '                "-c:a", "pcm_s16le", "-f", "caf", sys.argv[3]], check=True)',
  ].join('\n');
  const converted = spawnSync(pythonPath(v4Root),
    ['-I', '-c', program, path.join(providerRoot, 'engine', 'worker.py'), speech, caf],
    {shell: false, env: childEnvironment(v4Root), encoding: 'utf8', timeout: 15000});
  assert.equal(converted.status, 0, converted.stderr);
  assert.equal(fs.readFileSync(caf).subarray(0, 4).toString('ascii'), 'caff');
  fs.copyFileSync(caf, m4a);

  const durations = [];
  for (const [index, source] of [caf, m4a].entries()) {
    const job = path.join(root, `job-${index}`);
    const started = await run(['start', '--input', source, '--output-dir', job, '--diarization', 'off'], {root: fixture.root});
    assert.equal(started.state, 'queued');
    let status;
    const deadline = Date.now() + 45000;
    do {
      await sleep(200);
      status = await run(['status', '--job-dir', job], {root: fixture.root});
    } while (['queued', 'validating', 'loading', 'transcribing'].includes(status.state) && Date.now() < deadline);
    assert.equal(status.state, 'completed', JSON.stringify(status));
    const transcript = JSON.parse(fs.readFileSync(path.join(job, 'transcript.json'), 'utf8'));
    assert.equal(transcript.complete, true);
    assert.ok(transcript.durationSeconds > 10);
    assert.match(transcript.segments.map(segment => segment.text).join(' '), /[А-Яа-яЁё]{3}/u);
    durations.push(transcript.durationSeconds);
  }
  assert.equal(durations[0], durations[1]);
});

test('native Whisper recognizes explicit English and auto-detects Russian and English without changing GigaAM', {
  skip: !fixture && !process.env.CI, timeout: 240000,
}, async t => {
  assert.ok(fixture);
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const original = path.join(root, 'example.wav');
  prepareSpokenFixture(original);
  const english = JSON.parse(fs.readFileSync(path.join(providerRoot, 'development/english-fixture.json'), 'utf8'));
  const englishPath = path.join(providerRoot, 'development', english.localFile);
  const bytes = fs.readFileSync(englishPath);
  assert.equal(bytes.length, english.bytes);
  assert.equal(digest(bytes), english.sha256);

  async function transcribe(input, name, args) {
    const job = path.join(root, name);
    assert.equal((await run(['start', '--input', input, '--output-dir', job, '--diarization', 'off', ...args], {root: fixture.root})).state, 'queued');
    let status;
    const deadline = Date.now() + 100000;
    do {
      await sleep(250);
      status = await run(['status', '--job-dir', job], {root: fixture.root});
    } while (['queued', 'validating', 'loading', 'transcribing'].includes(status.state) && Date.now() < deadline);
    assert.equal(status.state, 'completed', JSON.stringify(status));
    assert.equal(status.model, whisper.model);
    const output = JSON.parse(fs.readFileSync(path.join(job, 'transcript.json'), 'utf8'));
    assert.equal(output.complete, true);
    assert.equal(output.modelRevision, whisper.revision);
    return output;
  }

  const explicit = await transcribe(englishPath, 'english', ['--language', 'en']);
  assert.equal(explicit.language, 'en');
  assert.match(explicit.segments.map(x => x.text).join(' '), /what your country can do for you/iu);
  assert.ok(explicit.segments.every(x => !Object.hasOwn(x, 'detectedLanguage')));

  // Place an actual speech pause between languages, so the streaming boundary
  // can select a quiet cut and each spoken excerpt has its own evidence.
  const mixed = path.join(root, 'mixed.wav');
  const program = [
    'import wave,sys',
    'a=wave.open(sys.argv[1],"rb"); b=wave.open(sys.argv[2],"rb")',
    'o=wave.open(sys.argv[3],"wb"); o.setparams(a.getparams())',
    'o.writeframes(a.readframes(a.getnframes())+bytes(16000*2*12)+b.readframes(b.getnframes())); o.close()',
  ].join('\n');
  const built = spawnSync(pythonPath(v4Root), ['-I', '-c', program, englishPath, original, mixed],
    {encoding: 'utf8', shell: false, env: childEnvironment(v4Root)});
  assert.equal(built.status, 0, built.stderr);
  const detected = await transcribe(mixed, 'mixed', ['--language', 'auto']);
  assert.equal(detected.language, 'auto');
  assert.ok(detected.segments.some(x => x.detectedLanguage === 'en' && /your country/iu.test(x.text)));
  assert.ok(detected.segments.some(x => x.detectedLanguage === 'ru' && /[а-яё]{3}/iu.test(x.text)));
  assert.ok(detected.durationSeconds > 30);
  assert.equal((await run(['doctor'], {root: fixture.root})).model, gigaamV4.model);
});

test('Windows cold private storage succeeds under a Restricted parent without inherited preference', {skip: process.platform !== 'win32'}, () => {
  const root = temporary(), directory = path.join(root, 'private');
  const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const before = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy -List | ConvertTo-Json -Compress'], {encoding: 'utf8', shell: false});
  const code = '$env:PSExecutionPolicyPreference=$null; & $env:TRELIO_TEST_NODE $env:TRELIO_TEST_SCRIPT $env:TRELIO_TEST_DIRECTORY; exit $LASTEXITCODE';
  const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Restricted', '-Command', code], {shell: false, encoding: 'utf8', timeout: 60000,
    env: {...process.env, TRELIO_TEST_NODE: process.execPath, TRELIO_TEST_SCRIPT: path.join(providerRoot, 'tests/private-storage-fixture.mjs'), TRELIO_TEST_DIRECTORY: directory}});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PRIVATE_STORAGE_OK/u);
  const after = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', 'Get-ExecutionPolicy -List | ConvertTo-Json -Compress'], {encoding: 'utf8', shell: false});
  assert.equal(after.stdout, before.stdout);
  fs.rmSync(root, {recursive: true});
});

test('both installable packages bind the same Audio2TXT code and model plans', () => {
  const local = JSON.parse(buildRuntimePackage(providerRoot).packageBytes);
  const cabinet = JSON.parse(buildRuntimePackage(path.join(providerRoot, '../audio2txt')).packageBytes);
  assert.equal(local.skill.runtimeVersion, cabinet.skill.runtimeVersion);
  const engine = pkg => Object.fromEntries(pkg.files
    .filter(file => /^(engine|scripts)\//u.test(file.path) || file.path.startsWith('references/workflow'))
    .map(file => [file.path, digest(Buffer.from(file.contentBase64, 'base64'))]));
  assert.deepEqual(engine(local), engine(cabinet));
});

test('model cache admits the encoded nested path only for the pinned GigaAM token file', async t => {
  const root = temporary();
  t.after(() => fs.rmSync(root, {recursive: true}));
  const tokens = gigaamV4.models.find(file => file.name === 'tokens.txt');
  const url = new URL(tokens.url);
  const location = '/api/resolve-cache/models' + url.pathname.replace('/resolve/', '/')
    .replace('/tokens.txt', '%2Ftokens.txt');
  const download = suffix => downloadArtifact(tokens, path.join(root, 'tokens.txt'), {
    fetcher: async target => target.href === tokens.url ?
      new Response(null, {status: 307, headers: {location: location + suffix}}) : new Response(null, {status: 403}),
  });
  await assert.rejects(download(''), /AUDIO_DOWNLOAD_FAILED/u);
  await assert.rejects(download('%2Fother'), /AUDIO_DOWNLOAD_ORIGIN_DENIED/u);
});

test('shared worker assigns a word at a pause only with uncontested activity', {timeout: 15000}, async t => {
  const {Worker} = await import('node:worker_threads');
  const {once} = await import('node:events');
  const root = temporary();
  const pcm = path.join(root, 'silence');
  fs.writeFileSync(pcm, Buffer.alloc(22 * 32000));
  const worker = new Worker(new URL('../engine/worker-host.mjs', import.meta.url),
    {workerData: {path: pcm, speech: false, config: {}}});
  t.after(async () => {
    await worker.terminate();
    fs.rmSync(root, {recursive: true});
  });
  async function assemble(words, turns) {
    worker.postMessage({type: 'separate-overlaps', pcm: true, words, turns});
    for (;;) {
      const [data] = await once(worker, 'message');
      if (data.type === 'progress') continue;
      assert.equal(data.type, 'result', data.message);
      return data.document.cues;
    }
  }
  const first = {speaker: 0, start: 100, end: 620};
  const later = {speaker: 1, start: 1400, end: 1800};
  for (const [turns, expected] of [
    [[first], '1'], [[later, first], '1'], [[{...later, start: 1000}, first], null],
    [[{...first, end: 330}, later], null], [[{...first, end: 290}, later], null],
  ]) {
    const [cue] = await assemble([{text: 'Реплика.', start: 300, end: 1100}], turns);
    assert.equal(cue.speaker, expected);
  }
  const words = [{start: 5000, end: 16160, text: '«Договорились.»'},
    {start: 16600, end: 16640, text: 'Вот'}, {start: 16760, end: 20840, text: 'прямо здесь.'},
    {start: 21000, end: 21320, text: 'Угу,'}];
  const turns = [{...words[0], speaker: 0}, {...words[2], speaker: 0}, {...words[3], speaker: 1}];
  const {joinedCues} = await import('../engine/audio2txt/joined-cues.mjs');
  const raw = await assemble(words, turns);
  const cues = joinedCues(raw);
  assert.equal(raw[1].speaker, null);
  assert.equal(raw[1].text, 'Вот');
  const reply = raw.map((cue, index) => index === 1 ? {...cue, text: 'Угу'} : cue);
  assert.deepEqual(joinedCues(reply), reply);
  const overlap = [{start: 0, end: 16601, speaker: '2', text: 'Другой голос.'}, ...raw];
  assert.deepEqual(joinedCues(overlap), overlap);
  assert.deepEqual(cues.map(c => [c.speaker, c.text]), [
    ['1', words[0].text], ['1', 'Вот прямо здесь.'], ['2', 'Угу,'],
  ]);
  assert.equal(cues[1].start, words[1].start);
  assert.equal(cues[1].end, words[2].end);
});
