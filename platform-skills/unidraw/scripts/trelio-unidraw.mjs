#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  assertBoardTitleAvailable, attachAsset, browserStep, exportBoard, findImportedBoard, importBackups, moveElement,
  renameFigure, verifyImport,
} from './browser.mjs';
import {
  changeGrouping, connectElements, duplicateSelection, editableState, insertBranch, moveSelection, reconnectLine,
  removeElement, renameById, resizeElement, setFill, setLayer, validElementId,
} from './editing.mjs';
import { chooseProject, copyBoard, createFromTemplate, gallery } from './boards.mjs';
import { canonicalBoardUrl, compileBoard, inspectScene, readScene, UniDrawError } from './model.mjs';

const SKILL = 'unidraw';
const VERSION = '1.2.5';
const ORIGIN = 'https://unidraw.io';
const DASHBOARD = ORIGIN+'/app';
const MAX_SPEC_BYTES = 192 * 1024;
const MAX_BACKUP_BYTES = 24 * 1024 * 1024;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const IMAGE_EXT = new Set(['.svg','.png','.jpg','.jpeg','.gif','.webp']);
const FILE_EXT = new Set(['.txt','.csv','.pdf','.xlsx','.docx','.pptx','.zip']);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REQUEST = /^[a-zA-Z0-9_-]{16,96}$/;
const SPEC_OPS = new Set(['create-board','inspect-board','apply-board-changes','verify-operation','copy-board','create-template-board']);
const OPERATIONS = new Set([...SPEC_OPS,'list-templates','commands','doctor','setup','ready']);
const error = code => { throw new UniDrawError(code); };
const hash = value => createHash('sha256').update(value).digest('hex');

// Existing local artifacts are read by reference. Model-generated plans
// arrive through the host's private pipe and never become local files.
async function readLocal(filename, limit) {
  if (typeof filename!=='string' || !isAbsolute(filename)) error('INVALID_LOCAL_INPUT');
  const handle = await open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size<1 || stat.size>limit) error('INVALID_LOCAL_INPUT');
    const bytes = Buffer.alloc(stat.size+1);
    const {bytesRead} = await handle.read({buffer:bytes,length:bytes.length,position:0});
    if (bytesRead!==stat.size) error('INVALID_LOCAL_INPUT');
    return bytes.subarray(0,bytesRead);
  } finally {
    await handle.close();
  }
}

async function readJson(filename,limit) {
  const bytes=await readLocal(filename,limit);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { error('INVALID_LOCAL_JSON'); }
}

export function parseCommand([operation,...args]) {
  if (!OPERATIONS.has(operation)) error('INVALID_COMMAND');
  if (SPEC_OPS.has(operation)) {
    if (args.length===1 && args[0]==='--input-stdin') return {operation,inputStdin:true};
    if (args.length!==2 || args[0]!=='--spec-file' || !isAbsolute(args[1])) error('INVALID_COMMAND');
    return {operation,specFile:args[1]};
  }
  if (args.length) error('INVALID_COMMAND');
  return {operation};
}

async function browserHost(env) {
  if (env.TRELIO_SKILL_ID!==SKILL ||
      !UUID.test(env.TRELIO_SKILL_COMPANY_ID??'') ||
      !UUID.test(env.TRELIO_SKILL_MEMBER_ID??'')) error('HOST_BINDING_REQUIRED');
  const route = env.TRELIO_BROWSER_SESSION_MODULE_URL;
  if (typeof route!=='string' || !route.startsWith('file:')) error('HOST_BINDING_REQUIRED');
  const host = await import(route);
  if (host.BROWSER_EXECUTION_SESSIONS_API!=='trelio.browser-execution-sessions/v1' ||
      typeof host.withPersistentBrowserSession!=='function') error('HOST_UPGRADE_REQUIRED');
  host.readBrowserSessionBinding({environment:env,expectedSessionClass:'messenger-profile'});
  let account;
  try { account=JSON.parse(env.TRELIO_SKILL_ACCOUNT_JSON??'null'); }
  catch { error('ACCOUNT_BINDING_REQUIRED'); }
  if (!UUID.test(account?.id??'') || !/^[0-9a-f]{64}$/i.test(account?.companyBinding??'') ||
      account.providerRef!==null) error('ACCOUNT_BINDING_REQUIRED');
  // The exact host-supplied account and company/member protect each profile.
  // A provider or unrelated Chrome profile is never accepted as an input.
  const accountDirectory=join(host.browserConfigHome(env),'unidraw',
    env.TRELIO_SKILL_COMPANY_ID.toLowerCase(),env.TRELIO_SKILL_MEMBER_ID.toLowerCase(),account.id.toLowerCase());
  return {host, accountDirectory};
}

async function privateDirectory(directory) {
  await mkdir(directory,{recursive:true,mode:0o700});
  const stat=await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(directory)!==resolve(directory) ||
      (typeof process.getuid==='function' && stat.uid!==process.getuid())) error('PRIVATE_DIRECTORY_INVALID');
  if (process.platform!=='win32') await chmod(directory,0o700);
}

export function createPlaywrightDriver(page,scratch) {
  return {
    ui:page, url:async()=>page.url(), title:()=>page.title(),
    navigate:url=>page.goto(url,{waitUntil:'domcontentloaded',timeout:20_000}),
    reload:()=>page.reload({waitUntil:'domcontentloaded',timeout:20_000}),
    async clickPoint([x,y], n = 1, modifier) {
      if (modifier) await page.keyboard.down(modifier);
      try { await page.mouse.click(x, y, { clickCount: n }); }
      finally { if (modifier) await page.keyboard.up(modifier); }
    },
    contextPoint:([x,y])=>page.mouse.click(x,y,{button:'right'}),
    press:key=>page.keyboard.press(key),
    async drag([x,y],[toX,toY]) {
      await page.mouse.move(x,y);
      await page.mouse.down();
      try { await page.mouse.move(toX,toY,{steps:14}); }
      finally { await page.mouse.up(); }
    },
    async pasteBranch([x, y], html) {
      await page.mouse.click(x, y);
      // Use the editor's ordinary paste handler. Generate the data transfer
      // inside this page so the user's system clipboard is never accessed.
      await page.evaluate(value => {
        const transfer = new DataTransfer();
        transfer.setData('text/html', value);
        const target = document.activeElement || document.body;
        target.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true, cancelable: true, composed: true, clipboardData: transfer,
        }));
      }, html);
    },
    async captureNativeClipboard(click, format) {
      // Divert exactly the editor's copy action in the isolated page.
      // No permission to read the clipboard and no access to existing bytes.
      const key = '__trelioUnidrawNativeCopy';
      await page.evaluate(({ name, format }) => {
        const clipboard = navigator.clipboard;
        if (!clipboard || Object.hasOwn(window, name)) throw Error('clipboard capture unavailable');
        const method = format === 'html' ? 'write' : 'writeText';
        const original = Object.getOwnPropertyDescriptor(clipboard, method);
        const record = { original, value: null, count: 0 };
        Object.defineProperty(window, name, { value: record, configurable: true });
        Object.defineProperty(clipboard, method, { configurable: true, value: async data => {
          let text = data;
          if (format === 'html') {
            const item = Array.isArray(data) && data.find(entry => entry.types.includes('text/html'));
            const blob = item ? await item.getType('text/html') : null;
            text = blob && blob.size <= 900_000 ? await blob.text() : null;
          }
          record.count++;
          if (record.count === 1 && typeof text === 'string' &&
              text.length < (format === 'html' ? 900_000 : 320)) record.value = text;
        } });
      }, { name: key, format });
      try {
        await click();
        try { await page.waitForFunction(name => window[name]?.count > 0, key, { timeout: 1800 }); }
        catch { return null; }
        return await page.evaluate(name => {
          const record = window[name];
          return record.count === 1 ? record.value : null;
        }, key);
      } finally {
        await page.evaluate(({ name, format }) => {
          const record = window[name];
          if (!record) return;
          const method = format === 'html' ? 'write' : 'writeText';
          if (record.original) Object.defineProperty(navigator.clipboard, method, record.original);
          else delete navigator.clipboard[method];
          delete window[name];
        }, { name: key, format });
      }
    },
    async chooseFiles(click,paths) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser',{timeout:12_000}),click()]);
      await chooser.setFiles(paths);
    },
    async downloadScene(activate) {
      // Register before activation: a generated backup can start downloading
      // in the same browser event tick. Observe rejection immediately in case
      // activation fails and the host closes the page before the waiter ends.
      const started = page.waitForEvent('download',{timeout:14_000});
      started.catch(()=>{});
      await browserStep('EXPORT_TRIGGER_FAILED',activate);
      const download = await browserStep('EXPORT_DOWNLOAD_EVENT_MISSING',()=>started);
      return browserStep('EXPORT_DOWNLOAD_FILE_FAILED',async()=>{
        const file = join(scratch,'export.unidraw');
        try {
          await download.saveAs(file);
          if (process.platform!=='win32') await chmod(file,0o600);
          return await readJson(file,MAX_BACKUP_BYTES);
        } finally {
          await rm(file,{force:true});
          await download.delete().catch(()=>{});
        }
      });
    },
  };
}

function allowedName(title) {
  // The dashboard takes the board name from the local filename. Fail closed
  // on OS-reserved names and separators instead of silently renaming output.
  if (typeof title!=='string' || title.length>108 || /[\\/:*?"<>|]/.test(title) ||
      /\.$/.test(title) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title)) error('INVALID_BOARD_NAME');
  return title;
}

const EDITS = new Map([
  ['insert-branch', insertBranch], ['reconnect-line', reconnectLine], ['connect-elements', connectElements],
  ['set-fill', setFill], ['resize-element', resizeElement], ['remove-element', removeElement],
  ['group-elements', changeGrouping], ['ungroup-elements', changeGrouping], ['duplicate-elements', duplicateSelection],
  ['set-layer', setLayer],
]);
const SHAPES = new Set(['shape','text','sticker','line','freedraw','frame','file','image']);
const COLOR = /^#[0-9a-f]{6}$/i;
const labelText = value => typeof value === 'string' && value.length <= 360 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
const displacement = (dx, dy, minimum = 8) => Number.isInteger(dx) && Number.isInteger(dy) &&
  Math.max(Math.abs(dx), Math.abs(dy)) <= 4000 && Math.max(Math.abs(dx), Math.abs(dy)) >= minimum;
const dimension = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 2400;
const revision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function patchOperations(value) {
  if (!Array.isArray(value) || value.length<1 || value.length>12) error('INVALID_BOARD_CHANGE');
  const prepared = [];
  const validRef = ref => validElementId(ref) || Boolean(ref && typeof ref === 'object' &&
    Number.isInteger(ref.branch) && ref.branch >= 0 && ref.branch < prepared.length &&
    validElementId(ref.node) && Object.hasOwn(prepared[ref.branch].compiled?.nodes ?? {}, ref.node));
  for (const op of value) {
    if (!op || typeof op !== 'object') error('INVALID_BOARD_CHANGE');
    let compiled;
    if (op.type==='rename') {
      if (!labelText(op.expectedLabel) || !labelText(op.label) || !op.label || op.label === op.expectedLabel ||
          (op.id === undefined ? !op.expectedLabel : !validRef(op.id))) error('INVALID_BOARD_CHANGE');
    } else if (op.type === 'insert-branch') {
      if (!validRef(op.anchorId) || !displacement(op.dx, op.dy)) error('INVALID_BOARD_CHANGE');
      compiled = compileBoard(op.plan);
    } else if (op.type === 'reconnect-line') {
      if (!validElementId(op.edgeId) || !validRef(op.targetId) || !['start','end'].includes(op.end) ||
          (op.expectedTargetId !== null && !validRef(op.expectedTargetId))) error('INVALID_BOARD_CHANGE');
    } else if (op.type === 'connect-elements') {
      if (!validRef(op.sourceId) || !validRef(op.targetId) ||
          (op.sourceSide !== undefined && !['left','right','top','bottom'].includes(op.sourceSide))) error('INVALID_BOARD_CHANGE');
    } else if (op.type === 'set-fill') {
      if (!validRef(op.id) || typeof op.expectedColor !== 'string' || typeof op.color !== 'string' ||
          !(COLOR.test(op.expectedColor) || op.expectedColor === 'transparent') || !COLOR.test(op.color) ||
          op.expectedColor.toLowerCase() === op.color.toLowerCase()) error('INVALID_BOARD_CHANGE');
    } else if (op.type === 'resize-element') {
      if (!validRef(op.id) || ![op.expectedWidth,op.expectedHeight,op.width,op.height].every(dimension) ||
          op.width<30 || op.height<24 || Math.max(Math.abs(op.width-op.expectedWidth),Math.abs(op.height-op.expectedHeight))<6) {
        error('INVALID_BOARD_CHANGE');
      }
    } else if (op.type === 'remove-element') {
      if (!validRef(op.id) || !SHAPES.has(op.expectedType) || !labelText(op.expectedLabel)) error('INVALID_BOARD_CHANGE');
    } else if (op.type === 'set-layer') {
      if (!validRef(op.id) || !Number.isSafeInteger(op.expectedIndex) || !['front','back'].includes(op.placement)) {
        error('INVALID_BOARD_CHANGE');
      }
    } else if (['move-group','move-element'].includes(op.type) && op.anchorId !== undefined) {
      if (!validRef(op.anchorId) || !displacement(op.dx, op.dy) ||
          (op.type === 'move-group' && (!Array.isArray(op.ids) || op.ids.length < 2 || op.ids.length > 160 ||
            !op.ids.every(validElementId) || new Set(op.ids).size !== op.ids.length)) ||
          (op.type === 'move-element' && op.ids !== undefined)) error('INVALID_BOARD_CHANGE');
    } else if (['group-elements','ungroup-elements','duplicate-elements'].includes(op.type)) {
      const minimum = op.type === 'duplicate-elements' ? 1 : 2;
      if (!Array.isArray(op.ids) || op.ids.length < minimum || op.ids.length > 160 ||
          !op.ids.every(validElementId) || new Set(op.ids).size !== op.ids.length ||
          (op.type !== 'group-elements' && (!validElementId(op.anchorId) || !op.ids.includes(op.anchorId)))) {
        error('INVALID_BOARD_CHANGE');
      }
    } else if (!['move-group','move-element','attach-file'].includes(op.type) || !labelText(op.anchorLabel) ||
        !op.anchorLabel || !displacement(op.dx, op.dy)) error('INVALID_BOARD_CHANGE');
    if(op.type==='attach-file' && (typeof op.file!=='string'||!isAbsolute(op.file)||
      ![IMAGE_EXT,FILE_EXT].some(set=>set.has(extname(op.file).toLowerCase())))) error('INVALID_LOCAL_INPUT');
    prepared.push(compiled ? { ...op, compiled } : op);
  }
  return prepared;
}

async function stageAsset(file,scratch,index) {
  const name=allowedName(basename(file));
  const bytes=await readLocal(file,MAX_ASSET_BYTES);
  const directory=join(scratch,'asset-'+index);
  await mkdir(directory,{mode:0o700});
  const path=join(directory,name);
  await writeFile(path,bytes,{mode:0o600,flag:'wx'});
  return {path,name,bytes:bytes.length,kind:IMAGE_EXT.has(extname(name).toLowerCase())?'image':'file'};
}

const sceneFingerprint = scene => hash(JSON.stringify(readScene(scene).elements
  .map(e=>[e.id,editableState(e)])
  .sort((a,b)=>a[0].localeCompare(b[0]))));

export function prepareSpec(operation,spec) {
  if (!spec || typeof spec!=='object' || Array.isArray(spec)) error('INVALID_SPECIFICATION');
  if (operation==='verify-operation') {
    if (!REQUEST.test(spec.requestId??'')) error('REQUEST_ID_REQUIRED');
    return {requestId:spec.requestId};
  }
  if (operation==='inspect-board') {
    const offset=spec.offset??0, limit=spec.limit??20, query=spec.query??'';
    if (!Number.isInteger(offset)||offset<0||offset>20_000||!Number.isInteger(limit)||limit<1||limit>30||
        typeof query!=='string'||query.length>120) error('INVALID_INSPECT_RANGE');
    return {board:canonicalBoardUrl(spec.board),offset,limit,query};
  }
  if (!REQUEST.test(spec.requestId??'')) error('REQUEST_ID_REQUIRED');
  const digest=hash(JSON.stringify(spec));
  if (operation === 'create-template-board') {
    if (!labelText(spec.template) || !spec.template ||
        (spec.templateKey !== undefined && (typeof spec.templateKey !== 'string' || !/^[a-f0-9]{24}$/.test(spec.templateKey)))) {
      error('INVALID_TEMPLATE_REQUEST');
    }
    return { requestId: spec.requestId, digest, template: spec.template, templateKey: spec.templateKey };
  }
  if (['create-board','copy-board'].includes(operation) && spec.project !== undefined &&
      (!labelText(spec.project) || !spec.project)) error('INVALID_PROJECT_NAME');
  if (operation === 'copy-board') {
    return { requestId: spec.requestId, digest, board: canonicalBoardUrl(spec.board),
      title: allowedName(spec.title), project: spec.project };
  }
  if (operation==='create-board') {
    const compiled=compileBoard(spec.plan);
    allowedName(compiled.title);
    return {requestId:spec.requestId,digest,compiled,project:spec.project};
  }
  if (spec.expectedRevision !== undefined && !revision(spec.expectedRevision)) error('INVALID_BOARD_REVISION');
  return {requestId:spec.requestId,digest,board:canonicalBoardUrl(spec.board),operations:patchOperations(spec.operations),
    expectedRevision:spec.expectedRevision};
}

async function verifyReady(page) {
  // Positive dashboard controls distinguish a signed-in browser from an
  // intermediate redirect, login form, maintenance page or stale profile.
  return page.getByRole('button',{name:'Импортировать',exact:true})
    .waitFor({state:'visible',timeout:4500}).then(()=>true,()=>false);
}

function resolveBranchRefs(change, completed) {
  const resolved = { ...change };
  for (const field of ['id','sourceId','targetId','anchorId','expectedTargetId']) {
    const ref = change[field];
    if (!ref || typeof ref !== 'object') continue;
    const node = completed[ref.branch]?.nodes?.find(item => item.key === ref.node);
    if (!node) error('BRANCH_REFERENCE_NOT_VERIFIED');
    resolved[field] = node.id;
  }
  return resolved;
}

export async function executeOnBoard(browser,operation,prepared,scratch,onProgress) {
  if (operation === 'list-templates') {
    return { templates: (await gallery(browser)).map(({ name, key }) => ({ name, key })) };
  }
  if (operation === 'create-template-board') return createFromTemplate(browser, prepared, onProgress);
  if (operation === 'copy-board') return copyBoard(browser, prepared, onProgress);
  if (operation==='create-board') {
    const {compiled} = prepared;
    const file=join(scratch,compiled.title+'.unidraw');
    await writeFile(file,JSON.stringify(compiled.scene),{mode:0o600,flag:'wx'});
    await assertBoardTitleAvailable(browser,compiled.title);
    if (!await verifyReady(browser.ui)) error('LOGIN_OR_DASHBOARD_REQUIRED');
    await importBackups(browser,[file],{
      selectProject: ui => chooseProject(ui, prepared.project),
      onWrite: () => onProgress({stage:'import'}),
    });
    const board=await findImportedBoard(browser,compiled.title);
    await onProgress({stage:'read_back',board});
    if (await browser.url()!==board) await browser.navigate(board);
    const expected=verifyImport(compiled.scene,await exportBoard(browser,board));
    await browser.reload();
    return {board,title:compiled.title,...expected,...verifyImport(compiled.scene,await exportBoard(browser,board))};
  }
  const {board} = prepared;
  await browserStep('BOARD_NAVIGATION_FAILED',() => browser.navigate(board));
  if (operation==='inspect-board') {
    const scene = await exportBoard(browser,board);
    const elements=inspectScene(scene);
    const found=elements.filter(e=>e.label.toLowerCase().includes(prepared.query.toLowerCase()));
    return {board,revision:sceneFingerprint(scene),total:found.length,offset:prepared.offset,
      elements:found.slice(prepared.offset,prepared.offset+prepared.limit),
      nextOffset:prepared.offset+prepared.limit<found.length?prepared.offset+prepared.limit:null};
  }
  const changes=[];
  // Freeze local bytes before any edits. A changed or missing attachment
  // cannot leave an otherwise valid batch half applied on preflight.
  const assets=new Map();
  for(const [index,change] of prepared.operations.entries()) if(change.type==='attach-file') {
    assets.set(change,await stageAsset(change.file,scratch,index));
  }
  if (prepared.expectedRevision && sceneFingerprint(await exportBoard(browser, board)) !== prepared.expectedRevision) {
    error('BOARD_REVISION_CHANGED');
  }
  for (const input of prepared.operations) {
    const change = resolveBranchRefs(input, changes);
    const onWrite = () => onProgress({stage:'apply',board,changes});
    const edit = EDITS.get(change.type) ?? (change.type === 'rename' && change.id ? renameById :
      (['move-element','move-group'].includes(change.type) && change.anchorId ? moveSelection : null));
    if (edit) {
      changes.push(await edit(browser, board, change, onWrite));
    } else {
      await onWrite();
      switch(change.type) {
        case 'rename': changes.push(await renameFigure(browser,board,change)); break;
        case 'attach-file': changes.push(await attachAsset(browser,board,{...change,...assets.get(input)})); break;
        default: changes.push(await moveElement(browser,board,change,change.type==='move-group'));
      }
    }
    await onProgress({stage:'read_back',board,changes});
  }
  const expected=sceneFingerprint(await exportBoard(browser,board));
  await browser.reload();
  if (expected!==sceneFingerprint(await exportBoard(browser,board))) error('SAVED_BOARD_NOT_VERIFIED');
  return {board,changes};
}

async function receiptAt(file) {
  try { return await readJson(file,128*1024); }
  catch (e) { if(e.code==='ENOENT') return null; throw e; }
}

async function replaceReceipt(file,receipt) {
  const next=file+'.'+process.pid+'.next';
  await writeFile(next,JSON.stringify(receipt),{mode:0o600,flag:'wx'});
  try { await rename(next,file); }
  finally { await rm(next,{force:true}); }
}

export async function runUniDraw(argv,env=process.env,stdin=process.stdin) {
  let operation='parse', stage='preflight', outcome='not_dispatched', receipt=null, receiptFile;
  let browserProfileFailure;
  try {
    if (argv.length===1&&argv[0]==='__trelio_accounts_import') return {schemaVersion:1,accounts:[]};
    const parsed=parseCommand(argv);
    operation=parsed.operation;
    if (operation==='commands') return {schemaVersion:1,operations:[...OPERATIONS],specFileOperations:[...SPEC_OPS],skillInputOperations:[...SPEC_OPS]};
    if (operation==='doctor') return {schemaVersion:1,state:'ready',skillVersion:VERSION,browser:'not_checked',connection:'not_checked'};
    let prepared=parsed.specFile?prepareSpec(operation,await readJson(parsed.specFile,MAX_SPEC_BYTES)):null;
    const {host,accountDirectory}=await browserHost(env);
    browserProfileFailure=host.browserProfileFailure;
    if (parsed.inputStdin) {
      // Parse through the signed host's bounded JSON reader before acquiring
      // a browser or looking up a receipt. Both routes compute the same digest.
      if (typeof host.readSkillInput!=='function') error('HOST_UPGRADE_REQUIRED');
      const specification=await host.readSkillInput(stdin).catch(()=>error('INVALID_LOCAL_JSON'));
      prepared=prepareSpec(operation,specification);
    }
    if (operation==='verify-operation') {
      const observed=await receiptAt(join(accountDirectory,'operations',hash(prepared.requestId)+'.json'));
      return {schemaVersion:1,state:'ready',receipt:observed??null};
    }
    if (prepared?.requestId) {
      const receipts=join(accountDirectory,'operations');
      await privateDirectory(receipts);
      receiptFile=join(receipts,hash(prepared.requestId)+'.json');
      const retained=await receiptAt(receiptFile);
      if (retained) {
        if (retained.digest!==prepared.digest || retained.operation!==operation) error('REQUEST_ID_REUSED');
        return {schemaVersion:1,state:retained.outcome==='confirmed_succeeded'?'ready':'error',receipt:retained,reused:true};
      }
    }
    const runtime=host.inspectBrowserRuntime();
    if (!runtime.runtimeReady) await host.bootstrapPlaywright();
    await privateDirectory(accountDirectory);
    const scratch=await mkdtemp(join(accountDirectory,'transfer-'));
    try {
      // The editor uses native canvas, pointer state and font metrics. Keep
      // editor commands in the same full Chrome mode as the manual login,
      // using the host's background window lifecycle to avoid stealing focus.
      // Dashboard-only reads do not need a full editor window.
      const headed = !['ready','list-templates'].includes(operation);
      const result=await host.withPersistentBrowserSession({
        label:'UniDraw',profileDirectory:join(accountDirectory,'profile'),lockPath:join(accountDirectory,'browser.lock'),
        downloadsDirectory:scratch,headed,startInBackground:operation!=='setup',
        async prepareContext(context) {
          // The package may select a dashboard or one exact first-party
          // board. Form values cannot navigate the authenticated profile to
          // unrelated origins. Subresources use the browser's own CSP.
          await context.route('**/*',route=>{
            const r=route.request();
            if (r.isNavigationRequest() && new URL(r.url()).origin!==ORIGIN) return route.abort();
            return route.fallback();
          });
        },
      }, async (page,_value,lease)=>{
        const browser=createPlaywrightDriver(page,scratch);
        if (operation==='setup'||operation==='ready') {
          await browser.navigate(DASHBOARD);
          if (operation==='ready') return {connected:await verifyReady(page)};
          while (Date.now()<lease.deadlineAt-1500&&!page.isClosed()) {
            if (await verifyReady(page)) return {connected:true};
            await new Promise(resolve=>setTimeout(resolve,850));
          }
          error('LOGIN_NOT_COMPLETED');
        }
        if (!receiptFile) return executeOnBoard(browser,operation,prepared,scratch,()=>{});
        return executeOnBoard(browser,operation,prepared,scratch,async progress=>{
          stage=progress.stage;
          if(!receipt) {
            // Persist the claim before the first possible provider write.
            // An interrupted run or second process cannot repeat a mutation.
            const next={schemaVersion:1,operation,digest:prepared.digest,outcome:'unknown',...progress};
            try { await writeFile(receiptFile,JSON.stringify(next),{mode:0o600,flag:'wx'}); }
            catch(e) { if(e.code==='EEXIST') error('OPERATION_ALREADY_CLAIMED'); throw e; }
            receipt=next;
            outcome='unknown';
          } else {
            receipt={...receipt,...progress};
            await replaceReceipt(receiptFile,receipt);
          }
        });
      });
      if(receipt) {
        const {title:_title,...structuralResult}=result;
        await replaceReceipt(receiptFile,{...receipt,outcome:'confirmed_succeeded',stage:'completed',...structuralResult});
      }
      return {schemaVersion:1,state:'ready',...result};
    } finally {
      await rm(scratch,{recursive:true,force:true});
    }
  } catch (cause) {
    // Browser errors may contain URLs, selectors, export paths and board
    // labels. Only the host can supply a public browser failure. Preserve the
    // operation receipt even when the final browser save failed after dispatch.
    const failure=browserProfileFailure?.(cause);
    return {schemaVersion:1,state:'error',operation,stage,outcome,
      code:failure?.code??(cause instanceof UniDrawError?cause.code:'UNIDRAW_RUNTIME_ERROR'),
      ...(failure?{message:failure.message}:{}),
      ...(receipt?.board?{board:receipt.board}:{}),
      ...(receipt?.changes?{changes:receipt.changes}:{}),
    };
  }
}

// На Windows путь TEMP может быть в форме 8.3. Сравниваем обе стороны
// после разрешения пути, иначе CLI молча завершится без результата.
if (typeof process !== 'undefined' && process.argv[1] &&
    await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  const result=await runUniDraw(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result.state === 'error' ? skillFailure(result) : result)+'\n');
  if(result.state==='error') process.exitCode=1;
}
