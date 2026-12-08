import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { run } from '../scripts/trelio-consultant-plus.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skillId = 'consultant-plus';
const cloudOrigin = 'https://cloud.consultant.ru';
const loginOrigin = 'https://login.consultant.ru';
const manifest = JSON.parse(await fs.readFile(new URL('../release.json', import.meta.url), 'utf8'));

async function fixture(t, { unlabelledTextboxes = true } = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-search-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = path.join(dir, 'visual.mjs');
  await fs.writeFile(host, `
    export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
    export const VISUAL_ATTACHMENT_FILE_API = 'trelio.visual-attachment-file/v1';
    export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
    export const VISUAL_AUTHENTICATION_DOCUMENT_API = 'trelio.protected-browser-auth-document/v1';
    ${unlabelledTextboxes ? "export const VISUAL_UNLABELLED_TEXTBOXES_API = 'trelio.visual-unlabelled-textboxes/v1';" : ''}
    export function runVisualSession({env,...input}) { return input; }
  `);
  await fs.writeFile(path.join(dir, 'trelio-workspace.mjs'), `
    import fs from 'node:fs/promises';
    export async function readPrivateJsonFile(file, opts) {
      if (opts.maximumBytes !== 24576 || opts.fatalUtf8 !== true) throw Error('fixture guard failed');
      return JSON.parse(await fs.readFile(file,'utf8'));
    }
  `);
  await fs.writeFile(path.join(dir, 'trelio-browser-session.mjs'), `
    export async function readSkillBrowserText(stream) {
      const chunks = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks));
      if (!text.trim()) throw Error('SKILL_BROWSER_TEXT_INVALID');
      return text;
    }
  `);
  const question = path.join(dir, 'question.json');
  await fs.writeFile(question, JSON.stringify({text:'RFC 9110 и пробел'}), {mode:0o600});
  const hostUrl = pathToFileURL(host).href;
  const env = { TRELIO_SKILL_ID: skillId, TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };
  return { dir, env, question };
}

test('signed provider preserves shared headless, paced search, manual handoff and original exports', async t => {
  const {env,question} = await fixture(t);
  const opened = await run(['open'], env);
  assert.equal(opened.operation, 'navigate');
  assert.equal(opened.args.url, 'https://cloud.consultant.ru/');
  assert.equal(opened.presentation, 'hidden');
  assert.equal(opened.observationMode, 'text');
  assert.equal(opened.semanticControls, true);
  assert.deepEqual(opened.domains, ['consultant.ru']);
  assert.deepEqual(opened.attachmentFilePolicy, { origins: ['https://cloud.consultant.ru'] });
  assert.equal(opened.attachmentDownloads, true);
  assert.deepEqual((await run(['setup'], env)).args, opened.args);
  assert.equal((await run(['show-login'], env)).operation, 'show-login');
  assert.equal((await run(['ready'], env)).operation, 'ready');
  assert.equal((await run(['close'], env)).operation, 'close');
  assert.deepEqual((await run(['type-text','--frameId','fresh','--inputFile',question],env)).args,
    {frameId:'fresh',text:'RFC 9110 и пробел'});
  const text = '  Поиск без файла 🧾\nвторая строка  ';
  assert.deepEqual((await run(['type-text','--frameId','fresh'], env, Readable.from([Buffer.from(text)]))).args,
    {frameId:'fresh',text});
  await assert.rejects(run(['type-text','--frameId','fresh'],env,Readable.from([])), /SKILL_BROWSER_TEXT_INVALID/);
  // Exercise the real adapter entrypoint and its stdin with no query path in argv.
  const native = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/trelio-consultant-plus.mjs', import.meta.url)),
    'type-text', '--frameId', 'fresh'], {env:{...process.env,...env},input:text,encoding:'utf8',timeout:15000});
  assert.equal(native.status,0,native.stderr);
  assert.deepEqual(JSON.parse(native.stdout).args,{frameId:'fresh',text});
  // An invented shortcut must fail before browser access and explain
  // recovery to the agent without reflecting the requested text.
  const unsupported = spawnSync(process.execPath,
    [fileURLToPath(new URL('../scripts/trelio-consultant-plus.mjs', import.meta.url)),
      'search', '--query', text],
    { env: { ...process.env, TRELIO_VISUAL_SESSION_MODULE_URL: 'file:///unreachable-host.mjs' },
      encoding: 'utf8', timeout: 15000 });
  assert.equal(unsupported.status, 1, unsupported.stderr);
  const refusal = JSON.parse(unsupported.stdout);
  assert.equal(refusal.state, 'error');
  assert.equal(refusal.code, 'MANAGED_SEARCH_INVALID_INPUT');
  assert.equal(refusal.reason, 'unsupported_command');
  assert.deepEqual(refusal.nextArguments, ['commands']);
  assert.match(refusal.message, /runtimeExecution\.localAction.*parameters\.browserText/u);
  assert.ok(!unsupported.stdout.includes('Поиск без файла'));
  assert.deepEqual((await run(['submit','--frameId','fresh'],env)).args,
    {action:'key',key:'Enter',frameId:'fresh'});
  assert.deepEqual((await run(['submit','--frameId','fresh','--x','74','--y','45'],env)).args,
    {action:'click',frameId:'fresh',x:74,y:45});
  assert.equal((await run(['answer-ready','--frameId','fresh'],env)).operation,'request-ready');

  // An empty filtered observation leaves both commands for document navigation
  // available on the same host. The unfiltered read supplies the next click frame.
  const document = await run(['read-text'], env);
  assert.equal(document.operation, 'read-text');
  assert.deepEqual(document.args, {});
  const contents = await run(['click', '--frameId', 'document', '--x', '64', '--y', '80'], env);
  assert.equal(contents.operation, 'click');
  assert.deepEqual(contents.args, { frameId: 'document', x: 64, y: 80 });

  const download = await run(['download-original','--frameId','fresh','--x','74','--y','45'],env);
  assert.deepEqual(download.args, {frameId:'fresh',x:74,y:45});
  assert.equal(download.operation, 'download-attachment');
  assert.deepEqual(download.attachmentFilePolicy, opened.attachmentFilePolicy);
  const reference = 'https://independent-source.example.test/document';
  assert.deepEqual((await run(['navigate','--url',reference],env)).args, { url: reference });
  await assert.rejects(run(['download-original','--url','https://cloud.consultant.ru/example'],env),
    /MANAGED_SEARCH_INVALID_INPUT/);
});

test('manual and protected login use the same signed account and keep credential delivery on the login page', async t => {
  const { env } = await fixture(t);
  const opened = await run(['open'], env);
  assert.deepEqual(opened.origins, [cloudOrigin, loginOrigin]);
  assert.deepEqual(opened.attachmentFilePolicy, { origins: [cloudOrigin] });

  const [passwordStep] = opened.authentication.steps;
  assert.equal(opened.authentication.steps.length, 1);
  assert.equal(passwordStep.origin, loginOrigin);
  assert.equal(passwordStep.documentPath, '/');
  assert.equal(passwordStep.challenge, 'form#w0.form_login');
  assert.deepEqual(passwordStep.fields, { login: '#loginform-login', password: '#loginform-password' });
  assert.equal(passwordStep.submit, '#buttonLogin');
  assert.ok(passwordStep.manual.includes('.login-form__confirmTOU-wrapper'));
  const [workingPage] = opened.authentication.success;
  assert.equal(workingPage.origin, cloudOrigin);
  assert.equal(workingPage.documentPath, '/cloud/cgi/online.cgi');
  assert.match(workingPage.selector, /x-search-box__input/u);

  // The host keeps one recipe across the browser and credential commands.
  // An empty-argument CLI cannot carry secrets or choose a destination.
  for (const command of ['credentials-setup', 'credentials-status', 'authenticate', 'credentials-forget']) {
    assert.deepEqual((await run([command], env)), { ...opened, operation: command, args: {} });
    await assert.rejects(run([command, '--password', 'synthetic-password'], env), /MANAGED_SEARCH_INVALID_INPUT/u);
    await assert.rejects(run([command, '--url', 'https://other.example.test/'], env), /MANAGED_SEARCH_INVALID_INPUT/u);
  }
  assert.deepEqual(await run(['setup'], env), { ...opened, operation: 'setup' });
});

test('only the dedicated search-controls read requests coordinates of unlabelled native fields', async t => {
  const { env } = await fixture(t);
  const discovery = await run(['read-search-controls', '--controlOffset', '40'], env);
  const ordinary = await run(['read-text'], env);
  assert.deepEqual(discovery, { ...ordinary, args: { includeUnlabelledTextboxes: true, controlOffset: 40 } });
  assert.deepEqual(ordinary.args, {});
  assert.ok(Object.hasOwn((await run(['commands'], env)).commands, 'read-search-controls'));
  await assert.rejects(run(['read-search-controls', '--selector', 'input'], env), /MANAGED_SEARCH_INVALID_INPUT/u);

  const legacy = await fixture(t, { unlabelledTextboxes: false });
  await assert.rejects(run(['read-search-controls'], legacy.env), /MANAGED_SEARCH_HOST_UPGRADE_REQUIRED/u);
  assert.equal((await run(['read-text'], legacy.env)).operation, 'read-text');
  assert.equal((await run(['screenshot'], legacy.env)).operation, 'screenshot');
});

test('rejects client overrides and unpaced Enter, while the exact package can discover accounts', async () => {
  for (const args of [['key','--frameId','fresh','--key','Enter'], ['open','--presentation','windowed'],
    ['submit','--frameId','fresh','--x','25'],
    ['type-text','--frameId','fresh','--text','closed'],['setup','--url','https://other-provider.test/']]) {
    await assert.rejects(run(args, {}), /MANAGED_SEARCH_INVALID_INPUT/);
  }
  await assert.rejects(run(['open'],{}), /MANAGED_SEARCH_HOST_REQUIRED/);
  const doctor = await run(['doctor'], {});
  assert.equal(doctor.minimumHostVersion, manifest.runtime.minimumHostVersion);
  assert.equal(doctor.runtimeVersion, manifest.runtime.version);
  assert.equal((await run(['doctor'],{})).hostVisualAvailable,false);
  assert.deepEqual(await run(['__trelio_accounts_import'],new Proxy({},{
    get(){throw Error('account import must not consult the environment');}
  })),{schemaVersion:1,accounts:[]});
  const built = buildRuntimePackage(root);
  const { files } = JSON.parse(built.packageBytes);
  assert.deepEqual(JSON.parse(Buffer.from(files.find(file => file.path === 'trelio-browser-text-input.json').contentBase64, 'base64')),
    {schemaVersion:1});
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-search-package-')));
  try {
    for (const file of files) await fs.writeFile(path.join(dir,file.path),Buffer.from(file.contentBase64,'base64'));
    const result = spawnSync(process.execPath,
      [path.join(dir,manifest.runtime.entrypoint.path),'__trelio_accounts_import'],{encoding:'utf8',timeout:15000});
    assert.equal(result.stderr,'');
    assert.equal(result.status,0);
    assert.deepEqual(JSON.parse(result.stdout),{schemaVersion:1,accounts:[]});
  } finally { await fs.rm(dir, {recursive:true,force:true}); }
});

test("skill keeps onboarding, browser handoff, workspace evidence, export and fallback decisions explicit", async () => {
  const instructions = await fs.readFile(new URL('../SKILL.md', import.meta.url), 'utf8');

  // Keep every pre-refactor security/evidence decision explicit while allowing
  // concise phrasing. These assertions cover the main delivered text itself;
  // the Markdown skill must not depend on inaccessible package references.
  const decisions = [
    /`parameters\.browserText`/u,
    /delivers the query over stdin/u,

    /Use the working session first/u,
    /offer to save login and password by\s+opening `credentials-setup`/u,
    /Use `setup` for requested manual sign-in, declined saving/u,
    /handoff without a second password submission/u,
    /The user completes protected input/u,
    /Keep routine work headless/u,
    /`read-text --query` filters lines in the current rendered snapshot/u,
    /`read-text --controlQuery` filters visible control labels/u,
    /`nextOffset` is null, switch to an unfiltered `read-text` in the same tab/u,
    /`Оглавление`, open it with the skill using the\s+control's coordinates and `frameId`/u,
    /Use `read-search-controls` to locate the textbox beside the search button\s+in the active panel/u,
    /Activate\s+`Найти` only after entering the query/u,
    /Read the article after navigation and verify its number, requested clauses\s+and applicable edition from the document itself/u,
    /will\*\*[\s\S]*Продолжить работу[\s\S]*not logout/u,
    /`download-original --frameId --x --y`/u,
    /Download\s+autonomously/u,
    /Before Agent Workspace handoff\/submit, save every exact source materially/u,
    /supporting conclusions, recommendations, controlling dates, quotes or edition/u,
    /Exclude exploratory\/unrelied results/u,
    /commentary[\s\S]*labeled commentary rather than primary source/u,
    /Do not automatically attach\s+or publish all sources outside that Workspace/u,
    /Prefer DOCX/u,
    /PDF for forms/u,
    /Unicode text/u,
    /no bulk result-list,[\s\S]*all-edition or corpus exports/u,
    /Never request, receive, store or inspect\s+login\/password, OTP, cookies, profile\s+files or session tokens/u,
    /independent public legal source/u,
    /wait for explicit selection/u,
    /not automatic switching/u,
    /Never enter protected ConsultantPlus via alternate credentials/u,
  ];
  for (const decision of decisions) assert.match(instructions, decision);
  assert.ok(Buffer.byteLength(instructions.trim()) <= 16384);

});
