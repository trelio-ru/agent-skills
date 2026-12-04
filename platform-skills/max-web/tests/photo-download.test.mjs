import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { addPhotoDownloadReferences, visibleMessages, findPhotoDownloadTarget,
  downloadPhotoAttachment, photoSourceDigest, readPhotoReferences, parseArguments, validateCommandOptions,
  prepareAssistAuthorization, assistTargetContext, prepareAssistPhotoViewer, inspectAssistDownloadSurface } from '../scripts/trelio-max.mjs';

const identity = { TRELIO_SKILL_ID:'max-web', TRELIO_SKILL_RUNTIME_VERSION:'2.13.1',
  TRELIO_SKILL_COMPANY_ID:'11111111-1111-4111-8111-111111111111',
  TRELIO_SKILL_MEMBER_ID:'22222222-2222-4222-8222-222222222222',
  TRELIO_SKILL_CONNECTION_ID:'33333333-3333-4333-8333-333333333333' };
const options = () => parseArguments(['download','--chat','https://web.max.ru/123',
  '--attachment-ref',`max-photo/v1.${'a'.repeat(64)}`,'--output',path.join(os.tmpdir(),'synthetic-photo.jpg')],identity);
const source = id => `https://i.oneme.ru/i?r=synthetic-${id}&expires=123`;
const photo = id => `<button class="tile"><img class="image" src="${source(id)}"></button>`;
const bubble = (...ids) => `<div class="messageWrapper">${ids.map(photo).join('')}<span class="meta">10:15</span></div>`;
const jpeg = Buffer.from([255,216,255,224,0,10,1,2,3,4,255,217]);

// Execute the actual DOM callbacks in an isolated realm. Only browser transport
// and clicks are simulated; lookup/ref hashing, viewer verification and the
// production atomic save/transfer all run unchanged.
const fixture = (html, { wrongViewer=false, viewerSource, zoomLayout=false, replaceOnTransfer=false, onScroll=()=>{} }={}) => {
  const {window,document}=parseHTML(`<html><body>${html}</body></html>`);
  window.HTMLElement.prototype.getBoundingClientRect=()=>({width:300,height:60,right:900});
  const realm=vm.createContext({document,window:{location:{href:'https://web.max.ru/123'},innerWidth:1280,
    getComputedStyle:()=>({display:'block',visibility:'visible'})},URL,HTMLElement:window.HTMLElement,HTMLAnchorElement:window.HTMLAnchorElement});
  const evaluate=async(fn,arg,node)=>{realm.fn=fn.toString();realm.argument=arg;realm.target=node;
    return JSON.parse(JSON.stringify(vm.runInContext(`(${fn.toString()})(${node?'target, ':''}argument)`,realm))??'null');};
  const events=new Map(),log=[];
  const response = bytes => ({status:()=>200,headers:()=>({'content-type':'image/jpeg','content-length':String(bytes.length)}),body:async()=>bytes,dispose:async()=>{}});
  const context={request:{get:async(url,config)=>{assert.equal(config.maxRedirects,0);assert.equal(config.maxRetries,0);
    return response(Buffer.from(new URL(url).searchParams.get('r')));}},route:async()=>{},unroute:async()=>{},
    addInitScript:async()=>{if(replaceOnTransfer===true)document.querySelector('dialog img')?.setAttribute('src',source('changed'));
      if(replaceOnTransfer==='retained')document.querySelector('dialog')?.insertAdjacentHTML('beforeend',`<img src="${source('other')}">`);}};
  const wrap=selector=>({count:async()=>document.querySelectorAll(selector).length,
    getAttribute:async name=>document.querySelector(selector)?.getAttribute(name),
    evaluate:async(fn,arg)=>evaluate(fn,arg,document.querySelector(selector)),
    scrollIntoViewIfNeeded:async()=>onScroll(document.querySelector(selector), document),
    waitFor:async()=>{assert.ok(document.querySelector(selector));},
    locator:xpath=>xpath==='img.image'?wrap(`${selector} img.image`):({click:async()=>{assert.match(xpath,/ancestor::button/);log.push('open-photo');
      const original=document.querySelector(selector).getAttribute('src');
      const displayed = wrongViewer ? source('other') : viewerSource?.(original) ?? original;
      const image = `<img src="${displayed}">`;
      const content = zoomLayout
        ? `<header><img src="${source('avatar')}"></header><div class="mover"><div class="content">${image}</div></div>`
        : image;
      document.body.insertAdjacentHTML('beforeend',`<dialog open>${content}<button>Скачать</button></dialog>`);}}),
    getByRole:()=>({count:async()=>document.querySelectorAll(`${selector} button`).length,
      click:async()=>{log.push('download-photo');await events.get('download')({url:()=> 'blob:https://web.max.ru/synthetic',
        suggestedFilename:()=> 'photo.jpg',saveAs:async file=>fs.writeFileSync(file,jpeg)});}})});
  const page={document,context:()=>context,url:()=> 'https://web.max.ru/123',evaluate,
    locator:wrap,on:(name,fn)=>events.set(name,fn),off:name=>events.delete(name),
    waitForFunction:async(fn,arg)=>{const value=await evaluate(fn,arg);
      if(!value)throw Error('Synthetic viewer timeout');
      return { jsonValue:async()=>value, dispose:async()=>{} };}};
  return {page,log};
};
const read = async(page,opts=options())=>{const messages=await visibleMessages(page,100);
  const candidates=await addPhotoDownloadReferences(page,opts,messages);return {messages,candidates};};

test('MAX photo refs distinguish same-minute bubbles and each album image without provider IDs',async()=>{
 const {page}=fixture(bubble('first')+bubble('second','third'));
 const {messages,candidates:all}=await read(page);
 const candidates=all.filter(row=>row.attachment.downloadRef===row.downloadRef);
 assert.equal(messages[0].messageKey,messages[1].messageKey);
 assert.equal(candidates.length,3);assert.equal(new Set(candidates.map(x=>x.downloadRef)).size,3);
 assert.equal(messages.flatMap(x=>x.attachments).filter(x=>x.downloadRef).length,3);
 assert.doesNotMatch(JSON.stringify(messages),/synthetic-|expires|i\.oneme/);
 const selected=await findPhotoDownloadTarget(page,{...options(),attachmentRef:candidates[2].downloadRef});
 assert.equal(selected.source,source('third'));
 // Provider signature refresh and preceding-message insertion preserve identity;
 // neither URL tokens nor the DOM position become the selector.
 page.document.querySelectorAll('img').forEach(n=>n.setAttribute('src',n.getAttribute('src').replace('expires=123','expires=456')));
 page.document.body.insertAdjacentHTML('afterbegin','<div class="messageWrapper">Earlier</div>');
 assert.equal((await findPhotoDownloadTarget(page,{...options(),attachmentRef:candidates[2].downloadRef})).source,source('third').replace('123','456'));
});

test('MAX photo refs refuse repeated images, changed bytes, other accounts/chats and decorative images',async()=>{
 const duplicate=fixture(bubble('same')+bubble('same'));
 const result=await read(duplicate.page);assert.equal(result.messages.some(m=>m.attachments.some(a=>a.downloadRef)),false);
 await assert.rejects(findPhotoDownloadTarget(duplicate.page,{...options(),attachmentRef:result.candidates[0].downloadRef}),{code:'MAX_PHOTO_REFERENCE_INVALID'});
 const {page}=fixture(bubble('original')+'<div class="messageWrapper"><img class="avatarImage" src="https://i.oneme.ru/i?r=avatar"></div>');
 const {candidates}=await read(page);assert.equal(candidates.filter(row=>row.attachment.downloadRef===row.downloadRef).length,1);
 const ref=candidates[0].downloadRef;
 for(const changed of [{memberId:'44444444-4444-4444-8444-444444444444'},{chat:'https://web.max.ru/456'}])
  await assert.rejects(findPhotoDownloadTarget(page,{...options(),...changed,attachmentRef:ref}),{code:'MAX_PHOTO_REFERENCE_INVALID'});
 page.document.querySelector('button.tile img').setAttribute('src',source('replacement'));
 await assert.rejects(findPhotoDownloadTarget(page,{...options(),attachmentRef:ref}),{code:'MAX_PHOTO_REFERENCE_INVALID'});
});

test('MAX photo download verifies the selected viewer and saves original bytes privately once',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'max-photo-test-'));
 try{
  const {page,log}=fixture(bubble('one')+bubble('two'));
  const {candidates}=await read(page);const output=path.join(directory,'saved.jpg');
  const result=await downloadPhotoAttachment(page,{...options(),attachmentRef:candidates[1].downloadRef,output});
  assert.equal(result.downloaded,true);assert.deepEqual(fs.readFileSync(output),jpeg);
  assert.equal(result.sizeBytes,jpeg.length);assert.match(result.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(log,['open-photo','download-photo']);
  if(process.platform!=='win32')assert.equal(fs.statSync(output).mode&0o777,0o600);
  assert.doesNotMatch(JSON.stringify(result),/synthetic-|expires|i\.oneme/);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('MAX photo download never clicks Download for a wrong or subsequently replaced viewer',async()=>{
 for(const config of [{wrongViewer:true},{replaceOnTransfer:true},{replaceOnTransfer:'retained'}]){
  const {page,log}=fixture(bubble('one'),config);const {candidates}=await read(page);
  await assert.rejects(downloadPhotoAttachment(page,{...options(),attachmentRef:candidates[0].downloadRef}),{code:'MAX_PHOTO_VIEWER_UNVERIFIED'});
  assert.deepEqual(log,['open-photo']);
 }
});

test('MAX photo download links a resized gallery tile to its original viewer image', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'max-photo-resize-'));
  try {
    const thumbnail = `${source('one')}&fn=w_480`;
    const { page, log } = fixture(bubble('one').replace(source('one'), thumbnail), {
      viewerSource: () => source('one'),
      zoomLayout: true,
    });
    const { candidates } = await read(page);
    const output = path.join(directory, 'saved.jpg');
    const result = await downloadPhotoAttachment(page, { ...options(), attachmentRef: candidates[0].downloadRef, output });
    assert.deepEqual(log, ['open-photo', 'download-photo']);
    assert.deepEqual(fs.readFileSync(output), jpeg);
    assert.doesNotMatch(JSON.stringify(result), /synthetic-|expires|i\.oneme/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('MAX does not infer a viewer match from a different CDN grant, resource, or unknown transformation', async () => {
  for (const displayed of [
    source('other'),
    source('one').replace('expires=123', 'expires=789'),
    source('one').replace('i.oneme.ru', 'example.com'),
    `${source('one')}&fn=w_480&fn=w_720`,
    `${source('one')}&fn=sqr_480`,
  ]) {
    const thumbnail = `${source('one')}&fn=w_480`;
    const { page, log } = fixture(bubble('one').replace(source('one'), thumbnail), { viewerSource: () => displayed });
    const { candidates } = await read(page);
    await assert.rejects(downloadPhotoAttachment(page, { ...options(), attachmentRef: candidates[0].downloadRef }),
      { code: 'MAX_PHOTO_VIEWER_UNVERIFIED' });
    assert.deepEqual(log, ['open-photo']);
  }
});

test('MAX photo identity rejects redirects, non-images, oversized/incomplete bodies and redacts network errors',async()=>{
 for(const patch of [{status:()=>302},{headers:()=>({'content-type':'text/html','content-length':'4'})},
  {headers:()=>({'content-type':'image/jpeg','content-length':String(5*1024*1024)})},
  {headers:()=>({'content-type':'image/jpeg','content-length':'999'})},
  {body:async()=>{throw Error('https://i.oneme.ru/private?SECRET');}}]){
  const response={status:()=>200,headers:()=>({'content-type':'image/jpeg','content-length':'4'}),body:async()=>Buffer.from('1234'),dispose:async()=>{},...patch};
  await assert.rejects(photoSourceDigest({context:()=>({request:{get:async()=>response}})},source('test')),error=>{
   assert.equal(error.code,'MAX_PHOTO_REFERENCE_UNAVAILABLE');assert.doesNotMatch(error.message,/SECRET|https:/);return true;});
 }
});

test('MAX photo assist carries the exact attachment ref into its worker and authorizes no message mutation', () => {
 validateCommandOptions(options());
 const assist = { ...options(), command: 'assist-start', fallbackFor: 'download' };
 const authorization = prepareAssistAuthorization(assist);
 assert.equal(authorization.mutationAuthorized, false);
 assert.deepEqual(assistTargetContext(authorization.operation).targetMessage, { attachmentRef: assist.attachmentRef });
 assert.notEqual(authorization.authorizationHash,
   prepareAssistAuthorization({ ...assist, attachmentRef: assist.attachmentRef.replace(/a$/u, 'b') }).authorizationHash);
 assert.throws(() => prepareAssistAuthorization({ ...assist, fallbackFor: 'reply' }));
 for(const patch of [{command:'reply',message:'test',confirm:true},
  {targetText:'10:15'},{attachmentIndex:2},{attachmentRef:'invalid'},{chat:'Display name'}])
  assert.throws(()=>validateCommandOptions({...options(),...patch}));
});

test('MAX photo assist shows the selected viewer when automatic source matching fails', async () => {
  const { page, log } = fixture(bubble('one') + bubble('two'), {
    viewerSource: original => original.replace('expires=123', 'expires=789'),
  });
  const { candidates } = await read(page);
  const target = { ...options(), attachmentRef: candidates[1].downloadRef };
  await prepareAssistPhotoViewer(page, target);
  assert.deepEqual(log, ['open-photo']);
  const viewer = page.document.querySelector('dialog[open]');
  assert.equal(viewer.querySelector('img').getAttribute('src'), source('two').replace('expires=123', 'expires=789'));
  const snapshot = await inspectAssistDownloadSurface(page, { assignRefs: true });
  assert.deepEqual(snapshot.controls.map(control => control.label), ['Скачать']);
  assert.doesNotMatch(JSON.stringify(snapshot), /synthetic-|expires|i\.oneme/);
  viewer.querySelector('img').setAttribute('src', source('one'));
  assert.notEqual((await inspectAssistDownloadSurface(page)).fingerprint, snapshot.fingerprint);
  viewer.removeAttribute('open');
  await assert.rejects(inspectAssistDownloadSurface(page), { code: 'MAX_ASSIST_DOWNLOAD_TARGET_CHANGED' });
});

test('MAX photo assist suggests reading the visible chat when the background thumbnail differs', async () => {
  const background = fixture(bubble('small-thumbnail'));
  const headed = fixture(bubble('large-thumbnail'));
  const { candidates } = await read(background.page);
  const target = { ...options(), attachmentRef: candidates[0].downloadRef };
  await assert.rejects(prepareAssistPhotoViewer(headed.page, target), {
    code: 'MAX_PHOTO_REFERENCE_INVALID', message: /read --headed/u,
  });
  assert.deepEqual(headed.log, []);
});

test('MAX photo budget cannot turn an unexamined duplicate into a unique selector',async()=>{
 const {page}=fixture(Array.from({length:21},(_,i)=>bubble(`photo-${i}`)).join(''));
 const {messages,candidates}=await read(page);
 assert.equal(candidates.length,0);assert.equal(messages.some(m=>m.attachments.some(a=>a.downloadRef)),false);
});

test('MAX repeats get distinct album refs only from the full ordered album with the same provider source', async () => {
  const {page}=fixture(bubble('same','middle','same'));
  const {messages}=await read(page);
  const [first,middle,last]=messages[0].attachments.map(attachment=>attachment.downloadRef);
  assert.match(first,/^max-photo\/v2\./);
  assert.match(middle,/^max-photo\/v1\./);
  assert.notEqual(first,last);
  const selected=await findPhotoDownloadTarget(page,{...options(),attachmentRef:last});
  assert.equal(selected.marker,'0:3');
  page.document.querySelectorAll('button.tile img').forEach(img=>
    img.setAttribute('src',img.getAttribute('src').replace('expires=123','expires=456')));
  assert.equal((await findPhotoDownloadTarget(page,{...options(),attachmentRef:last})).marker,'0:3');

  // Changing the ordered album or making identical previews point at separate
  // provider resources must never cause a previously verified copy to match.
  const wrapper=page.document.querySelector('.messageWrapper');
  wrapper.insertBefore(wrapper.children[1],wrapper.children[0]);
  await assert.rejects(findPhotoDownloadTarget(page,{...options(),attachmentRef:last}),{code:'MAX_PHOTO_REFERENCE_INVALID'});
  wrapper.querySelectorAll('button.tile img')[2].setAttribute('src',source('same').replace('expires=123','expires=789'));
  assert.equal((await read(page)).messages[0].attachments.filter(attachment=>attachment.downloadRef).length,1);
});

test('MAX recovers the same photo ref after a passive reopen replaces mixed CDN grants', async () => {
  const { page, log } = fixture(bubble('same','middle','same'));
  const { messages } = await read(page);
  const attachmentRef = messages[0].attachments[2].downloadRef;
  const photos = page.document.querySelectorAll('button.tile img');
  // The provider can rotate the opaque resource parameter as well as its
  // expiry. Model the two response URLs returning the same thumbnail bytes.
  const get = page.context().request.get;
  page.context().request.get = (url, config) => get(url.replace('synthetic-rotated','synthetic-same'), config);
  photos[2].setAttribute('src', source('rotated').replace('expires=123','expires=789'));
  let refreshes = 0;
  const resolved = await findPhotoDownloadTarget(page, { ...options(), attachmentRef }, async () => {
    refreshes++;
    for (const index of [0,2]) photos[index].setAttribute('src',source('rotated').replace('expires=123','expires=789'));
  });
  assert.equal(refreshes,1);
  assert.equal(resolved.marker,'0:3');
  assert.equal(resolved.downloadRef,attachmentRef);
  assert.deepEqual(log,[]);
});

test('MAX keeps different originals with identical thumbnails ambiguous after one exact reopen', async () => {
  const { page, log } = fixture(bubble('same','middle','same'));
  const { messages } = await read(page);
  const attachmentRef = messages[0].attachments[2].downloadRef;
  page.document.querySelectorAll('button.tile img')[2].setAttribute('src',
    source('same').replace('expires=123','expires=789'));
  let refreshes = 0;
  await assert.rejects(findPhotoDownloadTarget(page,{...options(),attachmentRef},async()=>{refreshes++;}),
    {code:'MAX_PHOTO_REFERENCE_INVALID'});
  assert.equal(refreshes,1);
  await assert.rejects(findPhotoDownloadTarget(page,{...options(),memberId:'44444444-4444-4444-8444-444444444444',attachmentRef},
    async()=>{assert.fail('A different account must not cause a reopen');}),{code:'MAX_PHOTO_REFERENCE_INVALID'});
  assert.deepEqual(log,[]);
});

test('MAX read restores duplicate photo refs from a complete fresh view and retains the neighbor', async () => {
  const { page } = fixture(bubble('same','same')+bubble('other'));
  const images = page.document.querySelectorAll('button.tile img');
  images[1].setAttribute('src', source('same').replace('expires=123','expires=789'));
  const opts = {...options(),limit:10};
  const initial = await visibleMessages(page,10);
  let refreshes = 0;
  const messages = await readPhotoReferences(page,opts,initial,async()=>{
    refreshes++;
    images[1].setAttribute('src',source('same'));
    return visibleMessages(page,10);
  });
  const refs = messages.flatMap(message=>message.attachments.map(attachment=>attachment.downloadRef));
  assert.equal(refreshes,1);
  assert.equal(refs.filter(Boolean).length,3);
  assert.equal(new Set(refs).size,3);
});

test('MAX read hydrates exact lazy album tiles and retains the independently verified neighboring photo', async () => {
  const html='<div class="messageWrapper">'+photo('visible')
    +'<button class="tile"><div class="image-placeholder"></div></button><span>Album</span></div>'
    +'<div class="messageWrapper">'+photo('neighbor')+'<span>Separate</span></div>';
  const {page}=fixture(html,{onScroll(tile,document){
    if (tile.querySelector('img.image')) return;
    assert.ok(tile.matches('button.tile'));
    tile.querySelector('.image-placeholder').innerHTML='<img class="image" src="'+source('lazy')+'">';
    document.querySelectorAll('.messageWrapper')[1].querySelector('img').remove();
  }});
  const initial=await visibleMessages(page,20);
  const messages=await readPhotoReferences(page,{...options(),limit:20},initial);
  assert.deepEqual(messages.map(message=>message.attachments.filter(attachment=>attachment.downloadRef).length),[2,1]);
});

test('MAX rebinds a lazily remounted image inside the same verified tile before opening', async () => {
  for (const replacement of [source('one').replace('expires=123', 'expires=456'), source('different')]) {
    const { page } = fixture(bubble('one'), { onScroll(tile) {
      const old = tile.querySelector('img.image');
      old.outerHTML = '<img class="image" src="'+replacement+'">';
    } });
    const { messages } = await read(page);
    const attachmentRef = messages[0].attachments[0].downloadRef;
    const selected = () => findPhotoDownloadTarget(page, { ...options(), attachmentRef });
    if (replacement === source('different')) {
      await assert.rejects(selected, { code: 'MAX_PHOTO_REFERENCE_INVALID' });
    } else {
      assert.equal((await selected()).source, replacement);
    }
  }
});
