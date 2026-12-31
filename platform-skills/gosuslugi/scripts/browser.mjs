import { backgroundBrowser, isOwnedPage } from './windows.mjs';
import { collectOriginStorage, restoreOriginStorage } from './storage.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createPrivateFile, ensurePrivateDirectory } from './native.mjs';
import { createRequire } from 'node:module';
import { authOrigin, challengeKind, childEnvironment, officialUrl, providerRequestAllowed, qrPasswordChoice, requireThat, RuntimeError, totpCode } from './core.mjs';
import { installLockedNpm, playwrightNpmFiles, playwrightVersion } from './dependency-mirror-npm.mjs';
import { accountBlock, credentialsRejected } from './auth-safety.mjs';

export const PLAYWRIGHT_VERSION = playwrightVersion;
export function dependenciesDirectory(root) { return path.join(root, 'runtimes', 'gosuslugi', `playwright-${PLAYWRIGHT_VERSION}`); }
export async function loadPlaywright(root) {
  const base = dependenciesDirectory(root), require = createRequire(path.join(base, 'entry.cjs'));
  try {
    requireThat(require('playwright-core/package.json').version === PLAYWRIGHT_VERSION, 'bootstrap_required');
    return require('playwright-core');
  } catch { throw new RuntimeError('bootstrap_required'); }
}
export async function bootstrapBrowser(root) {
  // An exact ready cache may be in use by another browser session. Reuse it.
  try { await loadPlaywright(root); return; } catch (error) { if (error.code !== 'bootstrap_required') throw error; }
  try { await loadPlaywright(root); return; } catch {}
  const base = dependenciesDirectory(root);
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const candidates = [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
    ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory, 'npm'))];
  let npm;
  for (const candidate of candidates) {
    try {
      const resolved = await fs.realpath(candidate);
      if (path.basename(resolved) === 'npm-cli.js') { npm = resolved; break; }
    } catch {}
  }
  requireThat(npm, 'standalone_node_npm_required');
  try { await installLockedNpm({npm, directory: base, ...playwrightNpmFiles(), env: childEnvironment()}); }
  catch { throw new RuntimeError('native_operation_failed'); }
  await loadPlaywright(root);
}

export function validatedStorage(state) {
  if (!state) return { cookies: [], origins: [] };
  requireThat(Array.isArray(state.cookies) && Array.isArray(state.origins) && state.cookies.length <= 2000 && state.origins.length <= 100, 'storage_state_invalid');
  for (const cookie of state.cookies) {
    const domain = typeof cookie.domain === 'string' ? cookie.domain.replace(/^\./, '') : '';
    requireThat(domain === 'gosuslugi.ru' || domain.endsWith('.gosuslugi.ru'), 'storage_state_origin_rejected');
  }
  for (const origin of state.origins) requireThat(officialUrl(origin.origin) && new URL(origin.origin).origin === origin.origin, 'storage_state_origin_rejected');
  return state;
}

export async function launchOwnedBrowser({ playwright, permit, channel = process.platform === 'win32' ? 'msedge' : 'chrome' }) {
  // launchServer exposes the exact child PID for native ownership registration.
  // Its endpoint is private process memory: no CLI/MCP/debug output contains it.
  const server = await playwright.chromium.launchServer({ channel, headless: false, timeout: 30000,
    env: childEnvironment(), args: ['--disable-breakpad', '--disable-crash-reporter'] });
  try {
    await permit('own', { pid: server.process().pid });
    const browser = await playwright.chromium.connect(server.wsEndpoint());
    await backgroundBrowser(browser);
    return { server, browser };
  } catch { await server.kill().catch(() => {}); throw new RuntimeError('browser_ownership_failed'); }
}

// ESIA serves both credentials and ordinary organization screens. Keep
// authOrigin intact for OAuth, callback validation and delegated login. In
// this owned portal the organization UI must never receive a stored secret.
function organizationProfile(value) {
  const url = new URL(value);
  return url.origin === 'https://esia.gosuslugi.ru' && /^\/profile\/org(?:\/|$)/.test(url.pathname);
}
function authenticationPage(value) {
  return authOrigin(value) && !organizationProfile(value);
}

// The two group controls leave the spinner running on a failed GET. Observe
// the browser's own requests, including manual clicks, without replaying them.
// Keep only the latest result for this document. An earlier response must not
// replace a later selection, and no URL, body or employee ID leaves the page.
function observeGroupLists(page) {
  let current;
  const reads = new WeakMap();
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) current = undefined; });
  page.on('request', request => {
    if (request.method() !== 'GET' || !['xhr', 'fetch'].includes(request.resourceType()) ||
        !organizationProfile(page.url()) || request.frame() !== page.mainFrame()) return;
    const url = new URL(request.url());
    if (url.origin !== 'https://esia.gosuslugi.ru') return;
    const list = /^\/profile\/rs\/orgs\/[^/]+\/emps\/[^/]+\/(in|out)\/?$/.exec(url.pathname)?.[1];
    if (!list) return;
    current = { list, state: 'pending' };
    reads.set(request, current);
  });
  page.on('response', response => {
    const result = reads.get(response.request());
    if (!result) return;
    result.httpStatus = response.status();
    // A site interstitial can return HTML with status 200 instead of JSON.
    // Even a JSON response proves only delivery, never membership or a grant.
    result.state = !response.ok() ? 'http_error' :
      /json/i.test(response.headers()['content-type'] ?? '') ? 'response' : 'unexpected_content';
  });
  page.on('requestfailed', request => {
    const result = reads.get(request);
    // Chromium appends ".Inspector" when routing aborted the request.
    if (result) result.state = /^net::ERR_BLOCKED_BY_CLIENT(?:\.Inspector)?$/.test(request.failure()?.errorText)
      ? 'blocked_by_client' : 'failed';
  });
  return () => current;
}

// A large agency can render dozens of groups. The result under the selected
// row can be beyond the working-text limit, while another popup can coexist
// with it. Report the visible states independently of the last HTTP response.
// No names from the list of employees or the picker are needed here.
function renderedGroupLists() {
  const view = {};
  // The member spinner is inside the row, whereas the candidate spinner
  // belongs to a separate modal. An old hidden list in another row must
  // not mask either one. These are UI observations, not a network verdict.
  const shown = node => node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const list = [...document.querySelectorAll('.group-wrapper :is(.no-emps,.emps-wrapper,.loader)')].find(shown);
  if (list) {
    const name = list.closest('.group-wrapper').querySelector('.group-info .name');
    if (name) view.members = { group: name.innerText.trim().replace(/\s+/g, ' '),
      state: list.matches('.loader') ? 'loading' : list.matches('.no-emps') ? 'empty' : 'shown' };
  }
  const picker = document.querySelector('my-modal-join-emps ngx-select#joinEmps');
  if (shown(picker)) {
    view.picker = picker.matches('.loading') ? 'loading' : 'shown';
    // ngx-select mounts the menu on focus and adds this row only when
    // filtering yields no matches. With an empty source it can hide the
    // entire menu, so neither its layout nor its caption is a reliable signal.
    // The same row may exist while ESIA is still fetching employees. Once
    // loading ends, local filtering can change the result without another GET.
    if (view.picker === 'shown' && picker.querySelector('.ngx-select__choices .ngx-select__item_no-found')) {
      view.candidates = 'empty';
    }
  }
  // ESIA may overlay the expired-session dialog on the still rendered
  // profile. Its message can follow a long list beyond the snapshot cutoff.
  // This is diagnostic only: it never triggers a login or a repeated action.
  if (/^\s*Ист[её]к срок действия сессии\s*$/imu.test(document.body.innerText)) view.sessionExpired = true;
  return view;
}

// Runs inside the owned page for both snapshot and dispatch. Options are a
// bounded extension of the existing click API, never arbitrary clickable divs.
// Portal constructor forms may omit ARIA linkage while preserving roles.
// The legacy POS widget has no ARIA roles and has its own narrower binding.
function pageControl(node, expected = null) {
  const visible = element => Boolean(element?.isConnected && element.getClientRects().length &&
    getComputedStyle(element).visibility !== 'hidden' && !element.closest('[hidden],[inert],[aria-hidden="true"]'));
  const enabled = element => !element.closest('[disabled],[aria-disabled="true"],.select__option--is-disabled,.select__control--is-disabled');
  if (node.hasAttribute('contenteditable')) {
    // Quill exposes a DIV editing host rather than an input/textarea. Reference
    // only the actual, enabled editing root: descendants, readonly islands and
    // page-wide editable documents must not become alternative input targets.
    if (!['DIV', 'P', 'SECTION'].includes(node.tagName) || !node.isContentEditable || node.parentElement?.isContentEditable ||
        !visible(node) || !enabled(node) || node.closest('[readonly],[aria-readonly="true"],a,button,[role="button"]')) return null;
    const owner = node.closest('epgu-cf-ui-html-input,.ql-container') || node.parentElement;
    const labelIds = (node.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const labels = labelIds.length <= 8 ? labelIds.map(id => document.getElementById(id)) : [];
    const labelled = labels.length && labels.every(element => element && !element.closest('[contenteditable]') &&
      !element.querySelector('input,textarea,select,[contenteditable]')) ? labels.map(element => element.textContent || '').join(' ') : '';
    // Never use editable text as its label. It may contain the entire petition;
    // snapshots expose field identity only, just as they do for native inputs.
    const label = (node.getAttribute('aria-label') || labelled || node.getAttribute('data-placeholder') || 'Редактор текста').trim().slice(0, 160);
    if (/password|one.time.code|\botp\b|totp|парол|одноразов|sms|смс/i.test(label + ' ' + (node.getAttribute('autocomplete') || ''))) return null;
    if (expected === 'binding') return { owner };
    if (expected && expected.owner !== owner) return null;
    return { tag: node.tagName.toLowerCase(), type: 'contenteditable', role: 'textbox', label,
      binding: { kind: 'contenteditable', mode: node.getAttribute('contenteditable'),
        editor: node.matches('.ql-editor') && node.parentElement?.matches('.ql-container') ? 'quill' : 'plain' } };
  }
  // The control selector also finds anchors/buttons inside restored rich text.
  // They are editor content, not independent controls: their labels would leak
  // existing petition text even though the body snapshot removes editing hosts.
  if (node.closest('[contenteditable]') || node.querySelector('[contenteditable]')) return null;
  // A role=button card may wrap a form. Keep the same field exclusions
  // in its full caption as in the page text, even beyond the short preview.
  const excluded = 'script,style,input,textarea,select,[contenteditable],noscript,[hidden],[aria-hidden="true"]';
  let caption = node.labels?.[0] || node;
  if (caption.querySelector(excluded)) {
    caption = caption.cloneNode(true);
    caption.querySelectorAll(excluded).forEach(child => child.remove());
  }
  const fullLabel = (node.getAttribute('aria-label') ||
    (caption.matches('input,textarea,select') ? '' : caption.textContent) || '').trim().replace(/\s+/g, ' ');
  const meta = { tag: node.tagName.toLowerCase(), type: node.getAttribute('type') || '', label: fullLabel.slice(0, 160) };
  // ESIA repeats the same action labels in every row. Keep the row name
  // with the reference so a user can select a group and re-rendering a span
  // for another group invalidates the old click, even with identical text.
  if (node.matches('span.pseudo-link')) {
    const group = node.closest('.group-wrapper')?.querySelector('.group-info .name');
    if (group) meta.group = group.innerText.trim().replace(/\s+/g, ' ');
  }
  // ESIA uses ngx-select without a native select or ARIA combobox. Both
  // dependent filters initially say "Все", so the caption alone cannot
  // identify a control. Keep the owner id on options and the search field
  // too, including when Angular reuses a node under a different filter.
  if (location.origin === 'https://esia.gosuslugi.ru' &&
      node.matches('.ngx-select__toggle, .ngx-select__item, .ngx-select__search')) {
    const filter = node.closest('ngx-select:is(#orgsFilter,#sysFilter,#groupsFilter),my-modal-join-emps ngx-select#joinEmps');
    if (filter) meta.filter = filter.id;
  }
  if (node.matches('label')) {
    // Retain the actual input, not its id: a label can be rebound while
    // keeping the same text and the same "for" attribute.
    const input = node.control;
    if (!input?.matches('input[type="file"]:enabled') || expected && expected !== 'binding' && expected.input !== input) return null;
    if (expected === 'binding') return { input };
    return { ...meta, binding: { kind: 'file-label' } };
  }
  // The two portal layouts link to different GET-only lists of charges.
  // Compare complete resolved destinations so that a payment path, query,
  // fragment or other host cannot inherit the read-only navigation behavior.
  if (node.matches('a[href]:not([download])') && location.origin === 'https://www.gosuslugi.ru' &&
      (node.href === 'https://www.gosuslugi.ru/pay' || node.href === 'https://www.gosuslugi.ru/pay/forPayment') &&
      (node.target || document.querySelector('base[target]')?.target || '_self').toLowerCase() === '_self' &&
      visible(node) && enabled(node)) {
    meta.paymentListUrl = node.href;
  }
  if (['input', 'textarea'].includes(meta.tag)) {
    // Publish only constraints actually declared by this field, never a portal-
    // wide character allowlist. HTML pattern belongs to INPUT, not textarea or
    // Quill. Binding it into metadata also invalidates refs after a rule change.
    const textInput = meta.tag === 'input' && ['text', 'search', 'tel', 'url', 'email', 'password'].includes(node.type);
    const pattern = textInput ? node.getAttribute('pattern') : null;
    const inputConstraints = {
      ...(pattern !== null && pattern.length <= 2048 ? { pattern } : {}),
      ...((textInput || meta.tag === 'textarea') && Number.isInteger(node.maxLength) && node.maxLength >= 0 ? { maxLength: node.maxLength } : {}),
    };
    if (Object.keys(inputConstraints).length) meta.inputConstraints = inputConstraints;
  }
  // Keep the actual destination and unabridged caption private until a
  // review is needed. A different href, submit target or caption beyond
  // the 160-character preview invalidates the reference like a replaced node.
  // The access card is a clickable heading in the portal. Recheck its
  // component at dispatch so a heading moved out of the card loses its ref.
  const accessCard = location.origin === 'https://lk.gosuslugi.ru' &&
    node.matches('lk-proxies-accesses .proxies-accesses__card h4') && fullLabel === 'Группы доступа';
  if (accessCard || node.matches('a,button,span.pseudo-link,[role="button"],input[type="submit"],input[type="image"]') ||
      meta.filter && node.matches('.ngx-select__toggle') || node.matches('.groups-list .items .item .name')) {
    const link = node.closest('a[href]');
    const submit = ['submit', 'image'].includes(meta.type.toLowerCase()) || Boolean(node.form && node.type === 'submit');
    meta.click = { fullLabel, href: link?.href ?? null, submit,
      formAction: submit && node.form ? (node.hasAttribute('formaction') ? node.formAction : node.form.action) : null };
    // The POS login button also submits the appeal after ESIA. Its own
    // adapter must be attached before that first click to observe the result.
    if (location.origin === 'https://pos.gosuslugi.ru' &&
        node.closest('button.esia-auth-button,.form-auth-overlay button')) meta.click.posSubmission = true;
    if (location.origin === 'https://lk.gosuslugi.ru' && !submit && visible(node) && enabled(node) &&
        /^Скачать(?: вс[её])?$/iu.test(fullLabel)) meta.click.download = true;
  }
  // The FSSP wizard names a category with an infinitive ("Подать …"). That
  // preparatory choice is not a submission, but the generic dangerous-label
  // filter also matches it. Recognize only this exact category on its official
  // form, before any visible form fields exist. Never infer navigation merely
  // from type=button: final submission controls can have that type too.
  if (location.origin === 'https://www.gosuslugi.ru' && location.pathname === '/600367/1/form' &&
      meta.tag === 'button' && node.type === 'button' && fullLabel === 'Подать ходатайство или объяснение' &&
      visible(node) && enabled(node)) {
    const scope = node.closest('main,[role="main"]') || document.body;
    const choices = [...scope.querySelectorAll('button')].filter(element => visible(element) && enabled(element) &&
      (element.getAttribute('aria-label') || element.textContent || '').trim().replace(/\s+/g, ' ') === fullLabel);
    const fields = [...scope.querySelectorAll('input:not([type="hidden"]),textarea,select,[contenteditable]:not([contenteditable="false"])')];
    const contextText = scope.innerText;
    if (choices.length === 1 && !fields.some(visible) && contextText.length <= 16000) {
      // Preserve both the actual container and its complete rendered screen in
      // private RAM. A review screen, inserted field, duplicate choice or moved
      // button invalidates the snapshot even if its short label stays the same.
      if (expected === 'binding') return { scope };
      if (expected && expected.scope !== scope) return null;
      return { ...meta, binding: { kind: 'fssp-petition-category', contextText } };
    }
  }
  if (!node.matches('[role="option"],.select__option[id^="react-select-"]')) return meta;
  if (!visible(node) || !enabled(node) || node.closest('a,button,input,textarea,select,[role="button"]')) return null;
  let owner, list, kind, optionScope = null;
  if (node.getAttribute('role') === 'option') {
    list = node.closest('[role="listbox"]');
    if (!visible(list) || !enabled(list)) return null;
    const listLinks = element => `${element.getAttribute('aria-controls') || ''} ${element.getAttribute('aria-owns') || ''}`.trim();
    const claims = list.id ? [...document.querySelectorAll('[role="combobox"][aria-controls],[role="combobox"][aria-owns]')]
      .filter(element => listLinks(element).split(/\s+/).includes(list.id)) : [];
    const owners = claims.filter(element => element.getAttribute('aria-expanded') === 'true' && visible(element) && enabled(element));
    if (owners.length) {
      if (owners.length !== 1 || !owners[0].id) return null;
      owner = owners[0]; kind = 'aria';
    } else if (!claims.length && location.origin === 'https://www.gosuslugi.ru' && /^\/\d+\/\d+\/form\/?$/.test(location.pathname)) {
      // The constructor can render an id-less listbox without aria-controls
      // or aria-owns. Find the smallest widget that contains both controls.
      // A shared form/page is not proof. Do not skip an ambiguous nearer
      // widget in favor of a larger container or override declared linkage.
      for (let scope = list.parentElement; scope && !scope.matches('form,main,body,html,[role="form"],[role="main"]');
        scope = scope.parentElement) {
        const inputs = [...scope.querySelectorAll('[role="combobox"]')].filter(visible);
        if (!inputs.length) continue;
        const lists = [...scope.querySelectorAll('[role="listbox"]')].filter(visible);
        if (inputs.length !== 1 || lists.length !== 1 || lists[0] !== list) return null;
        const input = inputs[0];
        if (!input.matches('input[role="combobox"][aria-expanded="true"]') ||
            !['text', 'search'].includes(input.type) || !enabled(input) || input.readOnly ||
            input.getAttribute('aria-readonly') === 'true' || listLinks(input)) return null;
        owner = input; optionScope = scope; kind = 'portal-aria-widget';
        break;
      }
      if (!owner) return null;
    } else return null;
  } else {
    if (location.origin !== 'https://pos.gosuslugi.ru' || !location.pathname.startsWith('/form/')) return null;
    const match = /^react-select-(\d+)-option-\d+(?:-\d+)*$/.exec(node.id);
    list = node.closest('.select__menu');
    const root = list?.parentElement;
    if (meta.tag !== 'div' || !match || !root?.matches('.basic-multi-select.form-control') ||
      !node.closest('.select__menu-list') || !visible(list) || !enabled(root)) return null;
    const owners = [...root.querySelectorAll('.select__control--menu-is-open input')].filter(element =>
      element.id === `react-select-${match[1]}-input` && visible(element) && enabled(element));
    if (owners.length !== 1) return null;
    owner = owners[0]; kind = 'pos-react-select';
  }
  if (expected === 'binding') return { owner, list, optionScope };
  if (expected && (expected.owner !== owner || expected.list !== list || expected.optionScope !== optionScope)) return null;
  return { ...meta, role: 'option', binding: { kind, ownerId: owner.id, listId: list.id, optionId: node.id } };
}

// Read back only in private runtime memory. Quill's paragraphs each represent
// one line and its last line terminator is implicit; innerText adds extra blank
// lines for P elements and therefore cannot verify the caller's exact text.
function editableText(node, kind) {
  if (kind !== 'quill') return node.innerText.replace(/\r\n?/g, '\n');
  const read = current => {
    if (current.nodeType === Node.TEXT_NODE) return current.data;
    if (current.nodeType !== Node.ELEMENT_NODE || current.matches('.ql-ui')) return '';
    if (current.tagName === 'BR') return '\n';
    const text = [...current.childNodes].map(read).join('');
    return /^(P|DIV|LI|BLOCKQUOTE|PRE|H[1-6])$/.test(current.tagName) && !text.endsWith('\n') ? text + '\n' : text;
  };
  const text = [...node.childNodes].map(read).join('');
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function nativePatternAccepts(node, text) {
  if (node.tagName !== 'INPUT' || !node.hasAttribute('pattern')) return true;
  // A detached clone uses the browser's own HTML pattern semantics, including
  // Unicode sets, without changing the real field, firing input/invalid events
  // or calling a service. Backend-only and undeclared rules remain unknown.
  const probe = node.cloneNode(false);
  probe.removeAttribute('id'); probe.removeAttribute('form'); probe.disabled = false;
  probe.value = text;
  return !probe.validity.patternMismatch;
}

export async function installPopupGuard(context) {
  await context.addInitScript(() => {
    // Chromium activates a popup before Playwright emits the new page event.
    // This context never adopts provider-created pages, so prevent their
    // creation in the page itself, including deferred window.open handlers.
    // A browser-level page listener remains a backup for other paths.
    let blocked = 0;
    const rejectPopup = () => { blocked++; return null; };
    // Keep assignment harmless for site bundles that wrap window.open. A
    // non-writable value would throw in strict-mode bundles during bootstrap.
    Object.defineProperty(window, 'open', { get: () => rejectPopup, set: () => {}, configurable: false });
    Object.defineProperty(window, '__trelioPopupGuard', { value: () => blocked, configurable: false });
    document.addEventListener('click', event => {
      const link = event.target instanceof Element ? event.target.closest('a[href],area[href]') : null;
      if (link?.target?.toLowerCase() === '_blank') { event.preventDefault(); blocked++; }
    }, true);
  });
}

// Share the snapshot's field exclusion with the full text review. Never
// capture a screenshot, form values, editor contents or an HTML dump.
function workingText(body, limit) {
  const copy = body.cloneNode(true);
  copy.querySelectorAll('script,style,input,textarea,select,[contenteditable],noscript,[hidden],[aria-hidden="true"]').forEach(node => node.remove());
  return (copy.textContent || '').replace(/\s+/g, ' ').slice(0, limit);
}

// A field can change without any change in the surrounding text. Bind a
// submission to the reviewed form while keeping field contents in this page.
// Scope the comparison to the actual form so unrelated widgets (for example
// a clock in the site header) cannot invalidate an otherwise identical order.
async function reviewForm(node) {
  const form = node.form || node.closest('form,[role="form"]');
  if (!form) return null;
  const fields = [...form.querySelectorAll('input,textarea,select,[contenteditable]')]
    .filter(field => !field.matches('input[type="hidden"],input[type="password"],[autocomplete="one-time-code"]'));
  const state = fields.map(field => [field.name, field.type, field.disabled, field.checked,
    field.isContentEditable ? field.innerText : field.value,
    field.files && [...field.files].map(file => [file.name, file.size, file.lastModified]),
    field.selectedOptions && [...field.selectedOptions].map(option => option.value)]);
  const bytes = new TextEncoder().encode(JSON.stringify([form.innerText, state]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.');
}

const ROLE_ORIGIN = 'https://roles.gosuslugi.ru';
const roleName = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';

// The chooser does not put the oid in the button. Its existing GET supplies
// a short name (first visible line) and a full name (button title). Neither
// the network order nor even the short name alone identifies an organization.
export function organizationCandidate(rows, oid) {
  if (!Array.isArray(rows)) return { state: 'unavailable' };
  // Compare the ID as supplied, without coercing arrays or objects into an ID.
  const matches = rows.filter(row => row?.oid === oid || row?.oid === Number(oid));
  if (!matches.length) return { state: 'no_match' };
  if (matches.length !== 1) return { state: 'ambiguous' };
  const short = roleName(matches[0].shortName), full = roleName(matches[0].fullName);
  if (!short || !full || /^(?:Частное|Физическое) лицо$/iu.test(short)) return { state: 'unavailable' };
  if (rows.some(row => row !== matches[0] && roleName(row?.shortName) === short &&
      roleName(row?.fullName) === full)) return { state: 'ambiguous' };
  return { state: 'matched', short, full };
}

// Observe only the role list requested by this top-level chooser. Never issue
// a request, read a login response, retain the body or export names/URLs.
// A new document or request immediately invalidates the previous decision,
// even when a superseded response finishes out of order.
export function observeOrganizationRoles(page, oid) {
  let current;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) current = undefined; });
  page.on('request', async request => {
    if (request.method() !== 'GET' || !['xhr', 'fetch'].includes(request.resourceType()) ||
        new URL(page.url()).origin !== ROLE_ORIGIN || request.frame() !== page.mainFrame()) return;
    const url = new URL(request.url());
    if (url.origin !== 'https://www.gosuslugi.ru' || url.pathname !== '/auth-provider/oauth/v1/roles') return;
    const pending = current = { state: 'pending' };
    try {
      const response = await request.response();
      if (pending !== current) return;
      const choice = response?.ok() && /json/i.test(response.headers()['content-type'] ?? '')
        ? organizationCandidate(await response.json(), oid) : { state: 'unavailable' };
      if (pending === current) current = choice;
    } catch {
      if (pending === current) current = { state: 'unavailable' };
    }
  });
  return () => current;
}

// Limit the automatic path to the actual role card, never a link or a form.
// The final check runs again on the same element after the native permit.
function organizationCard(button, target) {
  const clean = value => (value ?? '').replace(/\s+/gu, ' ').trim();
  return button.matches('button[type="button"]') && !button.disabled &&
    clean(button.title) === target.full && clean(button.innerText.split('\n')[0]) === target.short;
}

async function selectOrganization(portal) {
  const target = portal.currentOrganization?.();
  if (!target || target.state === 'pending') return 'pending';
  if (target.state !== 'matched') return target.state;
  // Use the same protected chooser and one-use references as choose-role.
  // A user can still select a role explicitly when this layout is unknown.
  const { choices } = await portal.roles();
  const matches = [];
  for (const { ref } of choices) {
    const { element } = portal.roleControls.get(ref);
    if (await element.evaluate(organizationCard, target)) matches.push(ref);
  }
  if (target !== portal.currentOrganization()) return 'pending';
  if (!matches.length) return 'pending';
  if (matches.length !== 1) return 'ambiguous';
  await chooseRole(portal, matches[0], target);
  return 'selected';
}

export class Portal {
  constructor(browser, permit, { helper, organizationId, onPhase, askCode, persist, onAuthRefused = async () => {}, getCredentialGate = () => null }) {
    this.helper = helper;
    this.browser = browser; this.permit = permit; this.onPhase = onPhase; this.askCode = askCode; this.persist = persist;
    this.onAuthRefused = onAuthRefused; this.getCredentialGate = getCredentialGate; this.manualReason = null;
    this.controls = new Map(); this.snapshotId = 0; this.loginSent = false; this.passwordSent = false; this.codeSent = false;
    this.qrSent = false;
    this.loginEntryClicked = false;
    this.organizationId = organizationId;
    if (organizationId) this.organizationRole = 'pending';
    this.roleChoiceClicked = false;
    this.roleChoiceRequired = false;
    this.selectedRoleKind = null;
    this.storageOrigins = new Set();
  }
  async open(state) {
    await this.permit();
    // Never launchPersistentContext and never storageState({path}). Chrome's
    // empty launcher profile is not used for browsing or credential entry.
    const seed = validatedStorage(state);
    this.storageOrigins = new Set(seed.origins.map(item => item.origin));
    // Cookies do not require a temporary page. Restore origin storage only
    // after our inactive window exists, through the private background tab.
    this.context = await this.browser.newContext({ storageState: { cookies: seed.cookies, origins: [] }, viewport: null,
      acceptDownloads: true, serviceWorkers: 'block' });
    await installPopupGuard(this.context);
    await this.context.route('**/*', route => {
      const request = route.request();
      if (request.isNavigationRequest() && request.frame().page() !== this.page)
        return route.abort('blockedbyclient');
      // Evaluate the actual browser request: static CDN access must never widen
      // officialUrl/authOrigin, persisted state, navigation or credential input.
      const requestInfo = { url: request.url(), navigation: request.isNavigationRequest(),
        method: request.method(), resourceType: request.resourceType() };
      if (!providerRequestAllowed(requestInfo)) return route.abort('blockedbyclient');
      return route.continue();
    });
    this.context.on('page', page => { void isOwnedPage(page).then(owned => {
      if (!owned) return page.close().catch(() => {});
    }); });
    this.page = await this.context.newPage();
    this.latestGroupList = observeGroupLists(this.page);
    if (this.organizationId) this.currentOrganization = observeOrganizationRoles(this.page, this.organizationId);
    // Playwright sets download policy when creating the context, before we
    // know which document the user will request. Only a single explicit
    // download action may collect an event from this owned page.
    this.page.on('download', file => {
      if (this.receiveDownload) this.receiveDownload(file);
      else void discardDownload(file);
    });
    this.page.on('framenavigated', frame => {
      if (officialUrl(frame.url())) this.storageOrigins.add(new URL(frame.url()).origin);
    });
    await restoreOriginStorage(this.context, seed, this.permit);
    this.page.setDefaultTimeout(10000);
    // The legacy /lk path currently resolves to the portal's rendered /404.
    // Begin at the public entrypoint and let its own sign-in control construct
    // the ESIA handoff instead of inventing an OAuth/redirect URL.
    await this.page.goto('https://www.gosuslugi.ru/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  async enterLogin() {
    await this.permit();
    const url = new URL(this.page.url());
    // This is a one-shot public navigation, never a reusable generic click.
    // Limit it to the home/error shell, require one exact visible control and
    // recheck the origin before the click. Credentials still go only to ESIA.
    requireThat(officialUrl(url.href) && ['gosuslugi.ru', 'www.gosuslugi.ru'].includes(url.hostname) &&
      ['/', '/404', '/404/'].includes(url.pathname), 'login_entry_page_rejected');
    if (this.loginEntryClicked) return false;
    const control = this.page.getByRole('button', { name: 'Войти', exact: true })
      .or(this.page.getByRole('link', { name: 'Войти', exact: true })).filter({ visible: true });
    const count = await control.count();
    if (count === 0) return false;
    requireThat(count === 1, 'login_entry_ambiguous');
    const href = await control.getAttribute('href');
    requireThat(href === null || officialUrl(new URL(href, url).href), 'login_entry_url_rejected');
    requireThat(this.page.url() === url.href, 'login_entry_page_changed');
    // Mark before dispatch: a navigation timeout is ambiguous and must never
    // cause another click, even when authenticate is resumed by the user.
    this.loginEntryClicked = true;
    await control.click();
    return true;
  }
  async inspectAuth() {
    await this.permit();
    requireThat(officialUrl(this.page.url()), 'unexpected_provider_origin');
    const text = await this.page.locator('body').innerText({ timeout: 10000 });
    const login = this.page.locator('input#login:visible');
    let password = this.page.locator('input[type="password"]:visible, input#password:visible, input[autocomplete="current-password"]:visible');
    if (authenticationPage(this.page.url()) && this.loginSent && !this.passwordSent && await login.count() === 0 && await password.count() === 0) {
      const onlyInput = this.page.locator('input:visible:not(#login):not([autocomplete="one-time-code"])');
      // ESIA also uses a text-type password component. Accept it only after
      // our login step, with a visible exact password label and one input.
      // Never infer a password from the only phone/OTP field on a fresh page.
      if (await onlyInput.count() === 1 && await this.page.getByText(/^(Введите пароль|Пароль)$/i).filter({ visible: true }).count() > 0)
        password = onlyInput;
    }
    const code = this.page.locator('input[autocomplete="one-time-code"]:visible, input[inputmode="numeric"]:visible:not(#login), input[type="tel"]:visible:not(#login)').filter({ visible: true });
    // The login screen can advertise "вход по коду" while its only numeric
    // input is the phone number. That is not an actual second-factor request.
    const hasCode = await login.count() === 0 && await password.count() === 0 && await code.count() > 0;
    const qrButton = this.page.getByRole('button', { name: /^Логин и пароль$/i }).filter({ visible: true });
    const qrChoice = qrPasswordChoice(text, {
      choiceCount: await qrButton.count(),
      loginCount: await login.count(),
      passwordCount: await password.count(),
      codeCount: await code.count(),
      checkboxCount: await this.page.locator('input[type="checkbox"]:visible').count(),
    });
    return { text, login, password, code, qrChoice, challenge: challengeKind(text, hasCode) };
  }
  async typeSecret(locator, value, delay) {
    await this.permit(); requireThat(authenticationPage(this.page.url()), 'secret_origin_rejected');
    requireThat(await locator.count() === 1, 'auth_input_ambiguous');
    await locator.fill('');
    // ESIA observes individual keyboard events; filling the complete value
    // can leave its internal form model empty despite the visible password.
    await locator.pressSequentially(value, { delay });
  }
  async authSubmit(pattern) {
    await this.permit(); requireThat(authenticationPage(this.page.url()), 'secret_origin_rejected');
    const button = this.page.getByRole('button', { name: pattern }).filter({ visible: true });
    requireThat(await button.count() === 1, 'auth_submit_ambiguous');
    // Exactly one submission. A timeout after click is ambiguous, not grounds
    // to click another matching button or press Enter as a blind retry.
    await button.click();
  }
  async roles() { return roleSnapshot(this); }
  async selectRole(ref) { return chooseRole(this, ref); }
  async authenticate(credentials, requestedRole = 'personal') {
    loginRole(requestedRole);
    this.manualReason = null;
    this.roleChoiceRequired = false;
    this.onPhase('authenticating'); let end = Date.now() + 90000;
    let publicReviewCandidate = null, publicReviewSince = 0, chooserSince = 0;
    while (Date.now() < end) {
      const current = await this.inspectAuth();
      const blocked = accountBlock(current.text);
      if (blocked) {
        await this.onAuthRefused(blocked.reason, blocked.retryAfterHours);
        this.manualReason = blocked.reason;
        this.onPhase('user_required'); return false;
      }
      if (credentialsRejected(current.text)) {
        await this.onAuthRefused('credentials_rejected'); this.manualReason = 'credentials_rejected';
        this.onPhase('user_required'); return false;
      }
      if (!authenticationPage(this.page.url())) {
        const url = new URL(this.page.url());
        const notFound = /^\/404\/?$/.test(url.pathname) || /ничего не нашлось|страница не найдена|страницу не найд|нет такой страницы/i.test(current.text);
        const login = this.page.getByRole('button', { name: 'Войти', exact: true })
          .or(this.page.getByRole('link', { name: 'Войти', exact: true })).filter({ visible: true });
        // A rendered public shell, its footer or a styled 404 never proves a
        // successful login. Prefer the portal's actual visible sign-in action.
        if (['gosuslugi.ru', 'www.gosuslugi.ru'].includes(url.hostname) && ['/', '/404', '/404/'].includes(url.pathname) && await login.count()) {
          const gate = this.getCredentialGate();
          if (gate) { this.manualReason = gate.reason; this.onPhase('user_required'); return false; }
          await this.enterLogin();
        } else if (!notFound && !await login.count() && !await current.password.count() &&
            !await current.login.count() && !await current.code.count() && await authenticatedPortalHeader(this.page)) {
          // A personal header alone is not proof of the requested role.
          if (this.organizationId && !['selected', 'manual'].includes(this.organizationRole)) {
            this.organizationRole = 'unavailable';
            this.onPhase('review_required'); return false;
          }
          await this.persist(await this.storage()); this.onPhase('ready'); return true;
        } else if (!await current.password.count() && !await current.login.count() && !await current.code.count()) {
          // Seasonal campaigns and other intermediate public pages are valid
          // provider UI but their meaning cannot be encoded permanently in
          // the runtime. Once the same page is stable for a short bounded
          // interval, hand its redacted snapshot to the model instead of
          // waiting 90 seconds or claiming that a person must intervene.
          const candidate = `${url.origin}${url.pathname}`;
          if (candidate !== publicReviewCandidate) {
            publicReviewCandidate = candidate;
            publicReviewSince = Date.now();
          } else if (Date.now() - publicReviewSince >= 1500) {
            this.onPhase('review_required'); return false;
          }
        }
      } else {
        publicReviewCandidate = null;
        // Re-entering ESIA invalidates the role proof attached to old cookies.
        // Only a new observed role choice can bind the next saved state; an
        // expired session must not inherit a previous account's role marker.
        if (!this.roleChoiceClicked) this.selectedRoleKind = null;
        const gate = this.getCredentialGate();
        if (gate) { this.manualReason = gate.reason; this.onPhase('user_required'); return false; }
        if (current.qrChoice) {
          // A failed/slow navigation leaves the QR page in place. The button
          // is clicked once per login attempt; a second click after an
          // ambiguous result would be an unverified retry.
          if (!this.qrSent) {
            this.qrSent = true;
            await this.authSubmit(/^Логин и пароль$/i);
          }
          await this.page.waitForTimeout(500); continue;
        }
        if (current.challenge === 'manual') {
          this.roleChoiceRequired = roleChallenge(current.text,
            await current.login.count() + await current.password.count() + await current.code.count() > 0);
          if (this.organizationId && this.roleChoiceRequired && new URL(this.page.url()).origin === ROLE_ORIGIN) {
            // A rendered heading can precede both the directory and the cards.
            // Once dispatched, wait for the existing return without another click.
            if (this.organizationRole === 'selected') {
              this.roleChoiceRequired = false;
              await this.page.waitForTimeout(500); continue;
            }
            if (!this.roleChoiceClicked) {
              chooserSince ||= Date.now();
              const result = await selectOrganization(this);
              if (result === 'pending' && Date.now() - chooserSince < 10000) {
                await this.page.waitForTimeout(250); continue;
              }
              this.organizationRole = result === 'pending' ? 'unavailable' : result;
              if (result === 'selected') {
                await this.page.waitForTimeout(500); continue;
              }
            }
          } else if (!this.organizationId && requestedRole === 'personal' && await choosePersonalRole(this, current)) {
            this.roleChoiceRequired = false;
            await this.page.waitForTimeout(500); continue;
          }
          this.onPhase('user_required'); return false;
        }
        if (current.challenge === 'totp' || current.challenge === 'user_code') {
          if (this.codeSent) { await this.page.waitForTimeout(500); continue; }
          const count = await current.code.count();
          requireThat(count === 1 || count === 6, 'auth_input_ambiguous');
          let code;
          if (current.challenge === 'totp' && credentials.totp) {
            const left = 30000 - Date.now() % 30000;
            if (left < 8000) await this.page.waitForTimeout(left + 250);
            await this.permit(); code = totpCode(credentials.totp);
          } else {
            this.onPhase('code_required'); code = await this.askCode(); this.onPhase('authenticating');
            // This only resets the short provider-redirect wait. The independent
            // native 30-minute lease (including this human wait) never changes.
            end = Date.now() + 90000;
          }
          // Human input may take minutes: recheck origin AND challenge before
          // typing. Never send a code into a changed login/password page.
          const fresh = await this.inspectAuth();
          requireThat(authenticationPage(this.page.url()) && fresh.challenge === current.challenge &&
            await fresh.code.count() === count, 'auth_challenge_changed');
          let providerSubmitted = false;
          const observeSubmission = request => {
            // Observe only that dispatch occurred, never headers/body/values.
            // An auto-submit may still be in flight while the OTP form remains
            // visible; its presence alone must not cause a second submission.
            if (officialUrl(request.url()) && (request.isNavigationRequest() || !['GET', 'HEAD'].includes(request.method()))) providerSubmitted = true;
          };
          this.context.on('request', observeSubmission);
          try {
            requireThat(typeof code === 'string' && /^\d{6}$/.test(code), 'auth_code_length_mismatch');
            if (count === 6) {
              // ESIA uses either native one-character inputs or its observed
              // controlled widget: six enabled tel/one-time-code inputs with
              // no maxlength/inputmode. Validate the complete layout before
              // consuming the guard; arbitrary fields never become an OTP form.
              const fields = await fresh.code.evaluateAll(elements => elements.map(input => ({
                maxLength: input.getAttribute('maxlength'), readOnly: input.readOnly,
                type: input.type, inputMode: input.inputMode, autocomplete: input.autocomplete, disabled: input.disabled,
              })));
              const nativeSegments = fields.every(input => input.maxLength === '1' && !input.readOnly);
              const controlledSegments = fields.every(input => input.maxLength === null && input.type === 'tel' &&
                input.inputMode === '' && input.autocomplete === 'one-time-code' && !input.disabled && !input.readOnly);
              requireThat(fields.length === 6 && (nativeSegments || controlledSegments),
                'auth_segmented_code_ambiguous');
            }
            this.codeSent = true;
            if (count === 1) await this.typeSecret(fresh.code, code, 60);
            else for (let index = 0; index < count; index++) await this.typeSecret(fresh.code.nth(index), code[index], 60);
            code = null;
            await this.page.waitForTimeout(1200);
            const after = await this.inspectAuth();
            if (!providerSubmitted && authenticationPage(this.page.url()) && after.challenge === current.challenge) {
              const button = this.page.getByRole('button', { name: /^(Продолжить|Подтвердить|Войти)$/i }).filter({ visible: true });
              requireThat(await button.count() <= 1, 'auth_submit_ambiguous');
              if (await button.count() === 1 && await button.isEnabled()) await this.authSubmit(/^(Продолжить|Подтвердить|Войти)$/i);
            }
          } finally { code = null; this.context.off('request', observeSubmission); }
        } else if (!this.loginSent && await current.login.count() === 1) {
          this.loginSent = true; await this.typeSecret(current.login, credentials.login, 35);
          if (!await current.password.count()) await this.authSubmit(/^(Продолжить|Далее|Войти)$/i);
        } else if (!this.passwordSent && await current.password.count() === 1) {
          this.passwordSent = true; await this.typeSecret(current.password, credentials.password, 60);
          await this.authSubmit(/^Войти$/i);
        }
      }
      await this.page.waitForTimeout(500);
    }
    // A timeout only means that the bounded automatic recognizers did not
    // prove the next state. It is not evidence that a person must act. Keep
    // the owned browser in the background and let the agent inspect the
    // redacted public-page snapshot before deciding whether to act or ask.
    this.onPhase('review_required'); return false;
  }
  async storage() {
    await this.permit();
    for (const frame of this.page.frames())
      if (officialUrl(frame.url())) this.storageOrigins.add(new URL(frame.url()).origin);
    const state = await collectOriginStorage(this.context, [...this.storageOrigins], this.permit);
    return validatedStorage(state);
  }
  async actionSafe() {
    await this.permit();
    requireThat(officialUrl(this.page.url()) && !authenticationPage(this.page.url()), 'authentication_is_private');
    requireThat(await this.page.locator('input[type="password"]:visible, input[autocomplete="one-time-code"]:visible').count() === 0, 'authentication_is_private');
  }
  reviewContext() {
    // Expose only the origin classification needed for model routing. Paths,
    // queries, fragments and page text can contain OAuth state or private data
    // and therefore never enter status/error payloads.
    try {
      const url = new URL(this.page?.url());
      if (url.protocol !== 'https:' || url.username || url.password)
        return { pageKind: 'browser_internal', origin: null };
      if (authenticationPage(url.href)) return { pageKind: 'official_auth', origin: url.origin };
      if (officialUrl(url.href)) return { pageKind: 'official_public', origin: url.origin };
      return { pageKind: 'external_https', origin: url.origin };
    } catch {
      return { pageKind: 'browser_internal', origin: null };
    }
  }
  async snapshot(redact) {
    await this.actionSafe();
    const pageUrl = this.page.url();
    const redactOutput = value => redact(value);
    for (const control of this.controls.values()) { await control.element.dispose(); await control.bindingHandle?.dispose(); }
    this.controls.clear(); this.snapshotId++;
    const text = await this.page.locator('body').evaluate(workingText, 16000);
    const controlsSelector = 'button,a,input,textarea,select,label,[contenteditable],[role="button"],[role="option"],.select__option[id^="react-select-"]';
    const organization = organizationProfile(pageUrl);
    // Quick selection is a div in a list of systems. Expanded search opens
    // with another div. The individual dropdown entries are ordinary links.
    const organizationControls = 'span.pseudo-link,.groups-list .items .item .name,' +
      'ngx-select:is(#orgsFilter,#sysFilter,#groupsFilter) .ngx-select__toggle';
    // The link into ESIA lives on lk.gosuslugi.ru, before organizationProfile
    // can match. Use the site's own click in this tab so its selected role
    // and the group-list observer stay together throughout the operation.
    const selectors = [controlsSelector];
    if (organization) selectors.push(organizationControls);
    if (new URL(pageUrl).origin === 'https://lk.gosuslugi.ru')
      selectors.push('lk-proxies-accesses .proxies-accesses__card h4:text-is("Группы доступа")');
    const elements = await this.page.locator(selectors.join(',')).elementHandles();
    const controls = [];
    for (const element of elements.slice(0, 400)) {
      if (!await element.isVisible()) { await element.dispose(); continue; }
      const meta = await element.evaluate(pageControl);
      if (!meta) { await element.dispose(); continue; }
      if (/password|hidden/.test(meta.type) || /парол|одноразов|TOTP|SMS|смс/i.test(meta.label)) { await element.dispose(); continue; }
      const ref = `${this.snapshotId}:${controls.length + 1}`;
      // Binding details and the payment destination remain in private RAM;
      // expose only redacted captions and the group preview for repeated links.
      const { binding, paymentListUrl, click, group, ...publicMeta } = meta;
      if (group) publicMeta.group = redactOutput(group).slice(0, 160);
      // Retain the actual screen or owner/list nodes as well as metadata, so
      // moving a control into an identical replacement container is stale.
      const bindingHandle = binding ? await element.evaluateHandle(pageControl, 'binding') : null;
      this.controls.set(ref, { element, meta, bindingHandle, url: this.page.url() }); controls.push({ ref, ...publicMeta, label: redactOutput(meta.label) });
    }
    const groupView = organization && await this.page.evaluate(renderedGroupLists);
    if (groupView?.members) groupView.members.group = redactOutput(groupView.members.group).slice(0, 160);
    await this.actionSafe(); requireThat(this.page.url() === pageUrl, 'fresh_snapshot_required');
    const groupList = organization && this.latestGroupList?.();
    return { origin: new URL(pageUrl).origin, text: redactOutput(text), controls, truncated: true,
      ...(organization && Object.keys(groupView).length ? { groupView } : {}),
      ...(groupList ? { groupList: { ...groupList } } : {}) };
  }
  async clickReview(target, ref, redact, offset = 0) {
    if (!offset) {
      const { screen, fingerprint } = await this.reviewScreen(target);
      const label = target.meta.click?.fullLabel ?? target.meta.label;
      // Redact the entire string BEFORE pagination, including credentials
      // that would straddle a chunk boundary. Only the working page is read.
      target.review = { fingerprint, text: redact(label + '\n\n' + screen) };
    }
    const review = target.review;
    requireThat(review && offset <= review.text.length, 'fresh_snapshot_required');
    // The control channel accepts 65536 characters including JSON escaping.
    // 8000 UTF-16 units fit even if every character needs a six-byte escape.
    let end = Math.min(offset + 8000, review.text.length);
    if (end < review.text.length && /[\ud800-\udbff]/.test(review.text[end - 1])) end--;
    const nextOffset = end < review.text.length ? end : null;
    return { ok: false, clicked: false, code: 'click_review_required', ref,
      origin: new URL(target.url).origin, tag: target.meta.tag, type: target.meta.type,
      submit: Boolean(target.meta.click?.submit), text: review.text.slice(offset, end), nextOffset };
  }
  async reviewScreen(target) {
    const screen = await this.page.locator('body').evaluate(workingText);
    const form = await target.element.evaluate(reviewForm);
    await this.actionSafe();
    requireThat(target.url === this.page.url(), 'fresh_snapshot_required');
    return { screen, fingerprint: form ?? screen };
  }
  async action(packet, redact) {
    await this.actionSafe();
    if (packet.action === 'navigate') {
      requireThat(officialUrl(packet.url) && !authenticationPage(packet.url), 'provider_url_rejected');
      await this.page.goto(packet.url, { waitUntil: 'domcontentloaded' }); this.controls.clear(); return;
    }
    const target = this.controls.get(packet.ref);
    requireThat(target && target.url === this.page.url(), 'fresh_snapshot_required');
    requireThat(await target.element.evaluate(node => node.isConnected), 'fresh_snapshot_required');
    const fresh = await target.element.evaluate(pageControl, target.bindingHandle);
    requireThat(fresh && JSON.stringify(fresh) === JSON.stringify(target.meta), 'fresh_snapshot_required');
    if (fresh.binding) requireThat(await target.element.isVisible() && await target.element.isEnabled(), 'fresh_snapshot_required');
    if (packet.action === 'review') return this.clickReview(target, packet.ref, redact, packet.offset);
    const label = fresh.click?.fullLabel ?? fresh.label;
    if (packet.action === 'click' || packet.action === 'upload' || packet.action === 'download') {
      const upload = packet.action === 'upload';
      const download = packet.action === 'download';
      if (download) {
        requireThat(fresh.click?.download, 'download_control_required');
        // A download attribute can bypass ordinary navigation routing.
        // Reject a foreign destination before clicking as well as checking
        // the actual download, which can come from a script or redirect.
        if (fresh.click.href) checkDownloadSource(fresh.click.href);
      }
      requireThat(fresh.type !== 'contenteditable', 'input_not_allowed');
      if (upload) {
        requireThat(await target.element.evaluate(node => {
          if (node.matches('input[type="file"]')) return !node.matches(':disabled');
          if (node.matches('label')) return Boolean(node.control?.matches('input[type="file"]:enabled'));
          // A button without type inside a form is a submit button in HTML.
          // The upload action must never use it as an attachment trigger.
          if (node.matches('button')) return node.type === 'button' || node.type === 'submit' && !node.form;
          return node.matches('[role="button"]') && !node.closest('a[href],button,input,label');
        }), 'upload_control_required');
      }
      const categoryNavigation = fresh.binding?.kind === 'fssp-petition-category';
      // A substring is a reason to show context, never proof of intent.
      // Only the exact reviewed control can continue. Reviewing a card does
      // not authorize submitting a form, a different button, or a replay.
      const sensitive = /отправ|подпис|подпиш|оплат(?:ить|ите)|подат|заказ|закаж|удал|подтверд|соглас|войти|парол|восстанов/i.test(label);
      const submit = fresh.click?.submit;
      if (packet.action === 'click' && packet.decision) {
        requireThat(target.review, 'click_review_required');
        requireThat(!fresh.click?.posSubmission, 'pos_submission_required');
        requireThat(packet.decision === 'user_confirmed' || (packet.decision === 'navigation' && !submit),
          'user_confirmation_required');
        if (packet.decision === 'user_confirmed') {
          const current = await this.reviewScreen(target);
          requireThat(current.fingerprint === target.review.fingerprint, 'fresh_snapshot_required');
        }
      } else if (submit || fresh.click?.posSubmission ||
          (!categoryNavigation && (sensitive || !fresh.paymentListUrl && /оплат/i.test(label)))) {
        // Only a known pre-dispatch branch may offer a continuation. Lower
        // level callers without the worker's redactor cannot export page text.
        if (packet.action === 'click' && redact) return this.clickReview(target, packet.ref, redact);
        throw new RuntimeError('manual_confirmation_required');
      }
      // target=_blank opens a native tab before Playwright can observe it.
      // The existing ownership policy rejects that tab, so reject the click
      // itself while the owned browser is still in the background.
      requireThat(fresh.paymentListUrl || !await target.element.evaluate(node => {
        const link = node.closest('a[href],area[href]');
        return link?.target?.toLowerCase() === '_blank';
      }), 'popup_requires_manual');
      // Consume references before dispatch, including ambiguous click failures.
      // No keyboard fallback may turn choosing a region into form submission.
      this.controls.clear(); await this.permit();
      if (fresh.paymentListUrl) {
        // Open the checked URL in this tab. Clicking the anchor could run an
        // unrelated JavaScript handler even when its href is read-only.
        await this.page.goto(fresh.paymentListUrl, { waitUntil: 'domcontentloaded' });
        return;
      }
      const before = await this.page.evaluate(() => window.__trelioPopupGuard?.());
      requireThat(Number.isInteger(before), 'browser_background_required');
      if (download) return this.downloadFile(target, before);
      // Arm interception before the trusted click, including when a custom
      // button opens a hidden file input. The system picker stays closed.
      const chooserPending = upload ? this.page.waitForEvent('filechooser', { timeout: 6000 }).catch(() => null) : null;
      let clickError = null;
      try { await target.element.click(upload ? { timeout: 5000 } : undefined); } catch (error) { clickError = error; }
      const chooser = await chooserPending;
      const after = await this.page.evaluate(() => window.__trelioPopupGuard?.()).catch(() => before);
      if (after > before) throw new RuntimeError('popup_requires_manual');
      if (clickError) throw clickError;
      if (upload) return this.attachFile(target, chooser, packet.filePath);
    } else if (packet.action === 'fill') {
      const editor = fresh.binding?.kind === 'contenteditable';
      requireThat((editor || ['input', 'textarea'].includes(target.meta.tag)) && !/password|file|hidden|submit|button/.test(target.meta.type) &&
        typeof packet.text === 'string' && packet.text.length <= 10000, 'input_not_allowed');
      const text = packet.text.replace(/\r\n?/g, '\n');
      const maximum = fresh.inputConstraints?.maxLength;
      requireThat(maximum === undefined || text.length <= maximum, 'input_length_rejected');
      await this.permit();
      requireThat(await target.element.evaluate(nativePatternAccepts, text), 'input_pattern_rejected');
      // Preflight rejection has made no input attempt and retains the ref.
      // Consume it only when dispatch is imminent; never repeat a sent fill.
      this.controls.clear(); await this.permit();
      // Playwright's native fill dispatches browser input events. Setting
      // innerHTML/textContent or calling Quill.setText would bypass the site's
      // form integration and could leave a visually filled but empty petition.
      await target.element.fill(text);
      if (editor) {
        let verified = false;
        for (let attempt = 0; attempt < 5; attempt++) {
          await this.permit();
          if (this.page.url() !== target.url || !await target.element.evaluate(node => node.isConnected)) break;
          if (await target.element.evaluate(editableText, fresh.binding.editor) === text) { verified = true; break; }
          // Observe delayed editor normalization without repeating the input.
          await this.page.waitForTimeout(50);
        }
        requireThat(verified, 'input_result_unverified');
        return { inputVerified: true };
      }
    } else throw new RuntimeError('unknown_page_action');
    this.controls.clear();
  }
  async downloadFile(target, before) {
    // A Blob can start synchronously during the click. Arm first and settle
    // both operations even on timeout. The worker serializes page commands
    // and the snapshot has already been consumed, so no retry is implicit.
    let timer;
    const pending = new Promise(resolve => {
      this.receiveDownload = file => {
        this.receiveDownload = null;
        clearTimeout(timer);
        resolve(file);
      };
      timer = setTimeout(this.receiveDownload, 10000, null);
    });
    const [file, clicked] = await Promise.all([pending,
      target.element.click({ timeout: 10000 }).then(() => true, () => false)]);
    try {
      const after = await this.page.evaluate(() => window.__trelioPopupGuard?.()).catch(() => before);
      requireThat(after === before, 'popup_requires_manual');
      requireThat(clicked && file, 'download_unconfirmed');
      await this.actionSafe();
      checkDownloadSource(file.url());
      return { download: await saveDocument(file, this.helper, this.permit) };
    } finally {
      if (file) await discardDownload(file);
    }
  }
  async attachFile(target, chooser, filePath) {
    requireThat(chooser, 'upload_control_required');
    const input = chooser.element();
    try {
      await this.actionSafe();
      // Use the chooser from the original document. A popup, iframe or
      // navigation (even back to the same URL) cannot inherit this file.
      requireThat(this.page.url() === target.url && await input.ownerFrame() === this.page.mainFrame() &&
        await target.element.evaluate((node, fileInput) =>
          node.isConnected && fileInput.isConnected && fileInput.ownerDocument === node.ownerDocument &&
          fileInput.matches('input[type="file"]:enabled:not([webkitdirectory])') &&
          (!node.matches('input,label') || fileInput === (node.control || node)), input), 'fresh_snapshot_required');
      let original;
      try {
        original = await fs.realpath(filePath);
        // Chromium reads the original file locally. Reject directories
        // (which the picker could expand), special files and leaf symlinks.
        requireThat((await fs.lstat(filePath)).isFile(), 'upload_file_invalid');
      } catch { throw new RuntimeError('upload_file_invalid'); }
      await this.permit();
      // Attach once. A failed response can follow the page's change event,
      // so callers must read the form before making any further attempt.
      try { await chooser.setFiles(original, { timeout: 5000 }); }
      catch { throw new RuntimeError('upload_result_unknown'); }
      return { fileAttached: true };
    } finally { await input.dispose().catch(() => {}); }
  }
  async close() { await this.context?.close(); }
}

function checkDownloadSource(value) {
  const source = value.replace(/^blob:/, '');
  requireThat(officialUrl(source) && !authOrigin(source), 'download_origin_rejected');
}

async function discardDownload(file) {
  await file.cancel().catch(() => {});
  await file.delete().catch(() => {});
}

async function saveDocument(file, helper, permit) {
  // Neither site-supplied filenames nor agent paths can choose a write
  // destination. Create a private result outside the vault, with the native
  // owner ACL already applied before Playwright streams the first byte.
  const directory = path.join(await fs.realpath(os.tmpdir()), 'fippo-document-' + randomUUID());
  const filePath = path.join(directory, 'document.bin');
  try {
    await ensurePrivateDirectory(directory, helper);
    await createPrivateFile(filePath, Buffer.alloc(0), helper);
    try {
      await file.saveAs(filePath);
      const { size } = await fs.stat(filePath);
      requireThat(size > 0, 'download_empty');
      await permit();
      return { filePath, sizeBytes: size };
    } catch (error) {
      // Only remove a file we successfully created with exclusive access.
      await fs.rm(filePath, { force: true }).catch(() => {});
      throw error;
    }
  } catch (error) {
    await fs.rmdir(directory).catch(() => {});
    throw error instanceof RuntimeError ? error : new RuntimeError('download_save_failed');
  }
}

export function loginRole(value = 'personal') {
  requireThat(['personal', 'manual'].includes(value), 'login_role_invalid');
  return value;
}

export function reusableRoleStorage(record, requestedRole = 'personal') {
  return loginRole(requestedRole) === 'personal' && record?.storageRole === 'personal' && record.storage
    ? record.storage : null;
}

export async function authenticatedPortalHeader(page) {
  // The current public portal component lib-header-auth renders this exact
  // button only in its user.authorized branch (the alternate branch renders
  // .login-button). The accessible name is static; no account name/avatar or
  // app state is read. Footer words about documents never prove login.
  const menu = page.locator('lib-header-auth button.authorized-user[aria-label="Меню пользователя"]').filter({ visible: true });
  if (await menu.count() === 1 && await menu.isEnabled()) return true;
  // Other official account pages may expose a direct logout control. Match
  // its complete accessible name, not a phrase in generic page text.
  const logout = page.getByRole('button', { name: 'Выйти', exact: true })
    .or(page.getByRole('link', { name: 'Выйти', exact: true })).filter({ visible: true });
  return await logout.count() === 1 && await logout.isEnabled();
}

export function roleChallenge(text, hasAuthFields) {
  // The default only covers a role chooser. Authentication, recovery and
  // legally meaningful confirmations never become role-selection controls.
  return !hasAuthFields && /выбор.*роли|войти как|выберите организацию|выбор организации/i.test(text) &&
    !/captcha|капч|робот|восстановлен|смен[аи] пароля|заблокирован|push|подтвердите.*(телефон|приложени)|биометри|смс|sms|одноразов|оплат|плат[её]ж|подпис[аы]/i.test(text);
}

async function requireChooser(portal) {
  await portal.permit();
  const current = await portal.inspectAuth();
  requireThat(authenticationPage(portal.page.url()) && roleChallenge(current.text,
    await current.login.count() + await current.password.count() + await current.code.count() > 0), 'role_chooser_required');
  return portal.page.url();
}

export async function choosePersonalRole(portal, current) {
  if (portal.roleChoiceClicked) return false;
  const url = portal.page.url();
  if (!authenticationPage(url) || !roleChallenge(current.text,
    await current.login.count() + await current.password.count() + await current.code.count() > 0)) return false;
  // ESIA can combine the fixed personal-role label with a sign-in action and
  // the account name in one element. Accept only one bounded visible match;
  // never choose by a person's name, position or organisation title.
  const target = portal.page.getByText(/(?:Физическое|Частное)\s+лицо/i).filter({ visible: true });
  if (await target.count() !== 1 || !await target.isEnabled()) return false;
  const meta = await target.evaluate(node => ({ tag: node.tagName.toLowerCase(), length: (node.textContent || '').trim().length }));
  if (['html', 'body', 'main', 'section', 'h1', 'h2', 'h3'].includes(meta.tag) || meta.length > 240) return false;
  const href = await target.getAttribute('href');
  if (href !== null && !officialUrl(new URL(href, url).href)) return false;
  if (await requireChooser(portal) !== url || await target.count() !== 1 || !await target.isEnabled()) return false;
  await portal.permit();
  if (portal.page.url() !== url) return false;
  // Consume before dispatch: resume cannot repeat an ambiguous identity click.
  portal.roleChoiceClicked = true;
  await target.click();
  portal.selectedRoleKind = 'personal';
  return true;
}

export async function roleSnapshot(portal) {
  const url = await requireChooser(portal);
  for (const entry of portal.roleControls?.values() || []) await entry.element.dispose();
  portal.roleControls = new Map();
  portal.roleSnapshotId = (portal.roleSnapshotId || 0) + 1;
  // Dedicated role output is deliberately smaller than a page snapshot: only
  // visible choices, no body text, form inputs, URLs or authentication state.
  // The exact static labels cover provider cards without button semantics.
  const candidates = portal.page.locator('button,a,[role="button"]')
    .or(portal.page.getByText(/^(Физическое лицо|Частное лицо|Юридическое лицо|Индивидуальный предприниматель)$/i, { exact: true }))
    .filter({ visible: true });
  const elements = await candidates.elementHandles();
  requireThat(elements.length <= 40, 'role_choices_ambiguous');
  const choices = [];
  for (const element of elements) {
    const label = (await element.innerText()).replace(/\s+/g, ' ').trim();
    const href = await element.getAttribute('href');
    // Navigation/help/login alternatives are not identities. A changed or
    // unknown chooser yields no usable refs rather than generic page access.
    if (!label || label.length > 240 || /^(Назад|Отмена|Выйти|Войти|Помощь|Поддержка|Регистрация|Логин и пароль)$/i.test(label) ||
      /принять|соглас|разреш|подтверд|далее|получить|создать|добавить|изменить|удалить|отправить|подпис|оплат|accept|consent|confirm|submit|pay|delete/i.test(label) ||
      !await element.isEnabled() || (href !== null && !officialUrl(new URL(href, url).href))) {
      await element.dispose(); continue;
    }
    const ref = `role:${portal.roleSnapshotId}:${choices.length + 1}`;
    portal.roleControls.set(ref, { element, label, url, href });
    choices.push({ ref, label });
  }
  requireThat(portal.page.url() === url, 'role_chooser_changed');
  return { choices, defaultRole: 'personal' };
}

export async function chooseRole(portal, ref, target = null) {
  const entry = portal.roleControls?.get(ref);
  requireThat(entry, 'fresh_role_reference_required');
  requireThat(await requireChooser(portal) === entry.url && await entry.element.isVisible() && await entry.element.isEnabled() &&
    (await entry.element.innerText()).replace(/\s+/g, ' ').trim() === entry.label &&
    await entry.element.getAttribute('href') === entry.href, 'role_chooser_changed');
  // References are one-use and bound to the current chooser. A following
  // organisation list requires a new roles call; an uncertain click is never
  // repeated using this snapshot. This permission does not authorise forms.
  const attempt = JSON.stringify([entry.url, entry.label]);
  portal.roleAttempts ||= new Set();
  requireThat(!portal.roleAttempts.has(attempt), 'role_choice_already_attempted');
  await portal.permit();
  requireThat(portal.page.url() === entry.url, 'role_chooser_changed');
  if (target) requireThat(await entry.element.evaluate(organizationCard, target) &&
    portal.currentOrganization() === target && portal.page.url() === entry.url, 'role_chooser_changed');
  portal.roleAttempts.add(attempt);
  const consumed = [...portal.roleControls.values()]; portal.roleControls.clear();
  portal.roleChoiceClicked = true;
  try { await entry.element.click(); }
  finally { await Promise.all(consumed.map(value => value.element.dispose().catch(() => {}))); }
  if (portal.organizationId) portal.organizationRole = target ? 'selected' : 'manual';
  portal.selectedRoleKind = !target && /(?:Физическое|Частное)\s+лицо/i.test(entry.label) ? 'personal' : 'other';
  portal.roleChoiceRequired = false;
}
