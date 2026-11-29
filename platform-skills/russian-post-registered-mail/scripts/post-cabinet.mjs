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
            if (typeof handleSiteCommand === 'function' &&
                ['cabinet_ready', 'cabinet_verification_required'].includes(result.state) &&
                pageOrigin(page) === targets[target].origin) {
              // Subscribe before a working UI action, after ESIA verification
              // and the Post origin check. Older hosts keep the same caller API.
              browser?.observeBrowserPage(page);
              return handleSiteCommand(page, command);
            }
            return { state: 'post_cabinet_unavailable' };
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
