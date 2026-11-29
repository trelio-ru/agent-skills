import { pathToFileURL } from 'node:url';

const registered = 'https://zakaznoe.pochta.ru';
const tracking = 'https://www.pochta.ru';
const passport = 'https://passport.pochta.ru';
const targets = {
  letters: { origin: registered, url: registered + '/', signInPath: '/api/v1/oauth' },
  tracking: { origin: tracking, url: tracking + '/tracking', signInPath: '/api/auth/login' },
};

const controlWait = { state: 'visible', timeout: 8000 };
const pageOrigin = page => {
  try { return new URL(page.url()).origin; }
  catch { return null; }
};

function visible(page, role, name) {
  return page.getByRole(role, { name, exact: true }).filter({ visible: true });
}

export function createPostCabinet(page, { target, confirm, client, esia }) {
  if (!Object.hasOwn(targets, target) || confirm !== true) throw new Error('post_sign_in_not_authorized');
  const destination = targets[target];
  let stage = 'initial';
  let problem;
  let helper;
  let observer;
  let callback;

  const signIn = () => visible(page, 'link', 'Войти');
  const signedIn = () => visible(page, 'button', 'Выйти').or(visible(page, 'link', 'Выйти'));

  async function hasExpectedSignIn(link) {
    if (pageOrigin(page) !== destination.origin || await link.count() !== 1) return false;
    try {
      const href = await link.getAttribute('href', { timeout: controlWait.timeout });
      if (!href) return false;
      const targetUrl = new URL(href, destination.url);
      return targetUrl.origin === destination.origin && targetUrl.pathname === destination.signInPath;
    } catch { return false; }
  }

  // Public pages also advertise the cabinet and letter composer. These links
  // do not establish sign-in. An exact visible sign-out action can do so.
  async function cabinetVerified() {
    return pageOrigin(page) === destination.origin &&
      await signedIn().count() === 1 && await signIn().count() === 0;
  }

  function stop(state, code, evidence) {
    problem = { state, code, stage, ...evidence };
    return { ...problem };
  }

  async function status() {
    if (problem) return { ...problem };
    if (stage === 'existing_cabinet') return await cabinetVerified()
      ? { state: 'cabinet_ready', origin: destination.origin }
      : { state: 'post_cabinet_unavailable' };
    if (!observer) return { state: stage };
    const observed = observer.snapshot();
    if (observed.phase === 'authorization_failed') return { state: 'sign_in_unresolved', stage, ...observed };
    if (observed.phase === 'esia_callback_verified') {
      if (callback?.page !== page || callback?.context !== page.context()) {
        return { state: 'sign_in_unresolved', stage, code: 'post_callback_context_changed' };
      }
      return await cabinetVerified()
        ? { state: 'cabinet_ready', origin: destination.origin }
        : { state: 'cabinet_verification_required', serviceResponse: observed.serviceResponse };
    }
    const origin = pageOrigin(page);
    return {
      state: observed.phase, stage,
      ...([destination.origin, passport].includes(origin) ? { origin } : {}),
      ...(observed.request ? { request: observed.request } : {}),
    };
  }

  async function advance() {
    // Tracking has an additional, visible provider choice. Only the same Page
    // at Post ID may dispatch it. Repeated status reads must never click it.
    if (target !== 'tracking' || stage !== 'login_dispatched' ||
        pageOrigin(page) !== passport || !['esia_request_pending', 'esia_request_not_observed']
          .includes(observer.snapshot().phase)) return status();
    const provider = visible(page, 'button', 'Госуслуги');
    try { await provider.waitFor(controlWait); }
    catch { return { state: 'post_id_control_unavailable', stage }; }
    if (pageOrigin(page) !== passport || await provider.count() !== 1) {
      return { state: 'post_id_control_unavailable', stage };
    }
    stage = 'esia_dispatched';
    try { await provider.click({ timeout: controlWait.timeout, noWaitAfter: true }); }
    catch { return stop('sign_in_unresolved', 'post_id_click_outcome_unknown'); }
    return status();
  }

  async function open() {
    if (stage !== 'initial' || problem) return status();
    stage = 'public_page';
    let response;
    try { response = await page.goto(destination.url, { waitUntil: 'domcontentloaded', timeout: 15000 }); }
    catch { return stop('post_unavailable', 'post_page_navigation_failed'); }
    if (pageOrigin(page) !== destination.origin) {
      return stop('post_unavailable', 'post_page_origin_changed');
    }
    const httpStatus = response?.status();
    if (httpStatus >= 400) {
      // A service error on the initial page is not a sign-in challenge.
      return stop('post_unavailable', 'post_page_http_error', { httpStatus });
    }
    try { await signIn().or(signedIn()).first().waitFor(controlWait); }
    catch { return stop('manual_fallback_available', 'post_sign_in_control_unavailable'); }
    if (await cabinetVerified()) {
      stage = 'existing_cabinet';
      return { state: 'cabinet_ready', origin: destination.origin };
    }
    const link = signIn();
    if (!await hasExpectedSignIn(link)) {
      return stop('manual_fallback_available', 'post_sign_in_control_unavailable');
    }
    stage = 'helper_pending';
    try {
      helper = await esia.createEsiaAuthorization(page, {
        ...client.options, configHome: client.configHome, origin: destination.origin, confirm: true,
      });
      // Observe both promises before dispatch. Waiting for either here could
      // block the same controller queue that must drive Post ID and status.
      helper.authenticated.then(result => { callback = result; }, () => {});
      observer = esia.observeEsiaAuthorization(helper);
    } catch (error) {
      return stop('manual_fallback_available', esia.safeAuthorizationFailure(error).error);
    }
    // Helper creation may await local setup. Recheck the exact visible control
    // after that gap so a changed destination cannot consume the authorization.
    if (!await hasExpectedSignIn(link)) return stop('manual_fallback_available', 'post_sign_in_control_changed');
    stage = 'login_dispatched';
    try { await link.click({ timeout: controlWait.timeout, noWaitAfter: true }); }
    catch { return stop('sign_in_unresolved', 'post_sign_in_click_outcome_unknown'); }
    return advance();
  }

  return { open, advance, status, async close() { await helper?.close(); } };
}

function normalizeTrackingTitle({ track, title, verifyOnly = false }) {
  if (typeof track !== 'string' || typeof title !== 'string' || typeof verifyOnly !== 'boolean') return null;
  track = track.trim().toUpperCase();
  title = title.trim();
  if (!/^[A-Z0-9]{1,32}$/.test(track) || !title || /[\r\n]/.test(title)) return null;
  return { track, title, verifyOnly };
}

export async function renameTrackingCard(page, command) {
  const input = normalizeTrackingTitle(command);
  if (!input) return { state: 'invalid_input' };
  const { track, title, verifyOnly } = input;
  const { url } = targets.tracking;
  const isTracking = () => page.url().split(/[?#]/)[0].replace(/\/$/, '') === url;
  const isPost = () => page.url() === 'about:blank' || [tracking, 'https://pochta.ru', registered].includes(pageOrigin(page));
  const wait = { timeout: 5000 };
  const load = { ...wait, waitUntil: 'domcontentloaded' };
  const card = page.locator('#tracking-card-portal:visible')
    .filter({ has: page.getByText(track, { exact: true }) });
  const number = card.getByText(track, { exact: true });
  const button = card.locator('#tracking-card__rename-button:visible');
  const editor = card.locator('#tracking-card__rename-input:visible');
  const signedOut = () => page.locator('a[href*="/api/auth/login"]:visible').count();
  async function read() {
    if (!isTracking()) throw new Error('tracking_required');
    if (await number.count() !== 1) {
      const search = page.locator('#tracking-toolbar__search-input:visible');
      await search.fill(track, wait);
      await search.press('Enter', wait);
    }
    await number.waitFor({ state: 'visible', ...wait });
    if (!isTracking() || await number.count() !== 1) throw new Error('ambiguous_card');
    if (await signedOut()) return 'login_required';
    await button.waitFor({ state: 'visible', ...wait });
    // This sibling holds the persisted label. Other card text can match the name.
    const label = button.locator('xpath=preceding-sibling::*[@title][1]');
    const current = await label.getAttribute('title', wait);
    if (current === null) throw new Error('missing_title');
    return current === title ? 'match' : 'different';
  }
  let saving = false;
  try {
    if (!isPost()) return { state: 'post_page_required' };
    if (!isTracking()) await page.goto(url, load);
    else if (verifyOnly) await page.reload(load);
    const before = await read();
    if (before === 'match' && !verifyOnly) {
      await page.reload(load);
      return { state: await read() };
    }
    if (before !== 'different' || verifyOnly) return { state: before };
    await button.click(wait);
    if (!isTracking() || await number.count() !== 1) throw new Error('card_changed');
    await editor.fill(title, wait);
    // Observe only the UI's exact save response before reload. Never send it directly.
    const response = page.waitForResponse(r => {
      const target = new URL(r.url());
      return target.origin === tracking &&
        target.pathname === '/api/tracking/api/v1/trackings/title' &&
        target.searchParams.get('track-number') === track && r.request().method() === 'PUT';
    }, wait).catch(() => null);
    saving = true;
    try { await editor.press('Enter', wait); } catch { /* Dispatch may have happened. */ }
    await response;
    if (!isTracking() || await editor.count()) return { state: 'save_unverified' };
    await page.reload(load);
    return { state: await read() === 'match' ? 'saved' : 'save_unverified' };
  } catch {
    return { state: saving ? 'save_unverified' : 'tracking_control_unavailable' };
  }
}

async function completeSentLetter(page, command) {
  const input = normalizeTrackingTitle(command);
  if (!input) return { state: 'invalid_input' };
  const { track, title } = input;
  // Require the visible tracking link of the open outgoing letter. A number
  // seen elsewhere in the cabinet or supplied from chat cannot select a card.
  const link = visible(page, 'link', track);
  try {
    if (pageOrigin(page) !== registered || await link.count() !== 1) {
      return { state: 'sent_card_unverified' };
    }
    const href = await link.getAttribute('href', { timeout: controlWait.timeout });
    const target = href && new URL(href, page.url());
    if (pageOrigin(page) !== registered || target?.origin !== tracking ||
        target.pathname.replace(/\/$/, '') !== '/tracking' ||
        (target.hash && target.hash !== '#' + track)) {
      return { state: 'sent_card_unverified' };
    }
  } catch {
    return { state: 'sent_card_unverified' };
  }

  let trackingPage;
  let renaming;
  try {
    // Use the same admitted browser context for tracking. The original page
    // stays open so receipt and letter downloads still target the same card.
    trackingPage = await page.context().newPage();
    renaming = (await renameTrackingCard(trackingPage, input)).state;
  } catch {
    renaming = 'tracking_control_unavailable';
  } finally {
    await trackingPage?.close().catch(() => {});
  }
  if (renaming === 'saved' || renaming === 'match') {
    return { state: 'sent_card_complete', track, renaming, title };
  }
  return { state: 'sent_card_title_pending', track, renaming };
}

// The agent calls this from ordinary Node using only descriptors returned by
// the two admitted `client` commands. The controller and the native ESIA
// authorizer retain Gosuslugi's existing account and deadline. Post owns its
// browser operations and never accepts a password, OTP or exported session.
export async function startPostBrowser({
  chromium, client, target, confirm, handleSiteCommand,
}) {
  if (!Object.hasOwn(targets, target) || confirm !== true) throw new Error('post_sign_in_not_authorized');
  if (typeof chromium?.launch !== 'function') throw new Error('post_playwright_unavailable');
  if (client?.ownership !== 'caller' || client?.browserAccess !== 'full_playwright_context' ||
      typeof client.modulePath !== 'string' || !client.controller?.moduleUrl) {
    throw new Error('post_gosuslugi_client_unavailable');
  }
  let browser;
  let cabinet;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try { await cabinet?.close(); }
    finally { await browser?.close(); }
  }
  let prepareCode = 'post_gosuslugi_client_unavailable';
  try {
    const esia = await import(pathToFileURL(client.modulePath).href);
    const { openBrowserController } = await import(client.controller.moduleUrl);
    prepareCode = 'post_playwright_unavailable';
    browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'msedge' : 'chrome', headless: false, timeout: 15000,
    });
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    cabinet = createPostCabinet(page, { target, confirm, client, esia });
    prepareCode = 'post_controller_unavailable';
    return await openBrowserController(client.controller, {
      onClose: close,
      async handle(command, browser) {
        switch (command?.action) {
          case 'cabinet-open': return cabinet.open();
          case 'cabinet-advance': return cabinet.advance();
          case 'cabinet-status': return cabinet.status();
          default: {
            const result = await cabinet.status();
            if (!['cabinet_ready', 'cabinet_verification_required'].includes(result.state) ||
                pageOrigin(page) !== targets[target].origin) {
              return { state: 'post_cabinet_unavailable' };
            }
            if (command?.action === 'complete-sent-letter') {
              return completeSentLetter(page, command);
            }
            if (command?.action === 'rename_tracking_card') {
              return target === 'tracking'
                ? renameTrackingCard(page, command)
                : { state: 'tracking_session_required' };
            }
            if (typeof handleSiteCommand !== 'function') return { state: 'post_cabinet_unavailable' };
            // Subscribe before a working UI action, after ESIA verification
            // and the Post origin check. Older hosts keep the same caller API.
            browser?.observeBrowserPage(page);
            return handleSiteCommand(page, command);
          }
        }
      },
    });
  } catch {
    // No command has run yet. A preparation failure may use the declared
    // manual route; an uncertain sign-in inside a live controller may not.
    await close().catch(() => {});
    throw new Error(prepareCode);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length === 3 && process.argv[2] === 'client') {
    process.stdout.write(JSON.stringify({ moduleUrl: import.meta.url, cabinetAction: 'cabinet-open' }) + '\n');
  } else {
    process.stderr.write('Usage: post-cabinet.mjs client\n');
    process.exitCode = 2;
  }
}
