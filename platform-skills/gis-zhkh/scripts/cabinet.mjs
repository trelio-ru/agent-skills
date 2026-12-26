import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { analyze } from './analysis.mjs';

const origin = 'https://dom.gosuslugi.ru';
const sites = new Set([origin, 'https://my.dom.gosuslugi.ru']);
const visible = { visible: true };
function housingPage(page) {
  try {
    return sites.has(new URL(page.url()).origin);
  } catch {
    return false;
  }
}
function signIn(page) {
  return page.getByText('Войти', { exact: true }).filter(visible);
}

// A valid callback may land on the public page or in the organization role.
// Require both a citizen heading and a personal control on that very page.
// A chooser stays with the human. No controller gets access to ESIA pages.
async function citizen(page) {
  if (!housingPage(page) || (await signIn(page).count())) return false;
  const role = page.getByText(/^Личный кабинет гражданина$/iu).filter(visible);
  const section = page
    .getByText(
      /^(Мои лицевые счета|Мои помещения|Мои приборы уч[её]та|Подключенные лицевые счета|Передать показания приборов уч[её]та)$/iu,
    )
    .filter(visible);
  return (await role.count()) === 1 && (await section.count()) > 0 && housingPage(page);
}

export function cabinetController(page, client, esia, handleSiteCommand) {
  // The in-memory dispatch key lives for this controller only. Once the
  // click starts, even a lost browser response must not allow a second send.
  const submitted = new Set();
  let started = false,
    helper,
    observer,
    verified,
    issue;
  async function status() {
    if (issue) return { state: issue };
    if (!observer) return { state: started ? 'cabinet_unavailable' : 'initial' };
    const observed = observer.snapshot();
    if (observed.phase !== 'esia_callback_verified') {
      return { state: observed.phase, ...(observed.request ? { request: observed.request } : {}) };
    }
    if (verified?.page !== page || verified.context !== page.context()) return { state: 'callback_mismatch' };
    return { state: (await citizen(page)) ? 'cabinet_ready' : 'cabinet_verification_required' };
  }
  async function open() {
    if (started) return status();
    started = true;
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    const button = signIn(page);
    await button.first().waitFor({ state: 'visible', timeout: 15000 });
    if (!housingPage(page) || (await button.count()) !== 1) return { state: 'login_unavailable' };
    // Subscribe before the click to avoid losing a fast redirect. A queued
    // controller must be free to poll while the separate authorize call runs.
    helper = await esia.createEsiaAuthorization(page, {
      ...client.options,
      configHome: client.configHome,
      origin,
      confirm: true,
    });
    helper.authenticated.then(
      (result) => {
        verified = result;
      },
      () => {},
    );
    observer = esia.observeEsiaAuthorization(helper);
    if (!housingPage(page) || (await button.count()) !== 1) {
      issue = 'login_changed';
      return status();
    }
    try {
      await button.click({ timeout: 8000, noWaitAfter: true });
    } catch {
      return { state: 'login_outcome_unknown' };
    }
    return status();
  }
  async function handle(command, events) {
    const action = command?.action;
    if (action === 'compare-bills') {
      try {
        return analyze(command.data);
      } catch {
        return { state: 'check_bill_data' };
      }
    }
    try {
      if (action === 'cabinet-open') return await open();
      const current = await status();
      if (action === 'cabinet-status' || current.state !== 'cabinet_ready') return current;
      if (action === 'read') {
        const offset = command.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) return { state: 'invalid_offset' };
        const body = await page.locator('body').innerText();
        if (!(await citizen(page))) return { state: 'cabinet_verification_required' };
        return {
          text: body.slice(offset, offset + 6000),
          nextOffset: body.length > offset + 6000 ? offset + 6000 : null,
        };
      }
      events?.observeBrowserPage(page);
      if (action === 'submit-readings') {
        if (command.confirm !== true) return { state: 'approval_required' };
        const { account, period, readings, label } = command;
        if (
          ![account, period, label].every((v) => typeof v === 'string' && v.trim()) ||
          !Array.isArray(readings) ||
          !readings.length
        )
          return { state: 'check_form' };
        // Compare visible values against the user's reviewed data immediately
        // before dispatch. Duplicate labels require a closer look at the form.
        for (const text of [account, period]) {
          if ((await page.getByText(text, { exact: true }).filter(visible).count()) !== 1)
            return { state: 'check_form' };
        }
        const ids = [];
        for (const item of readings) {
          if (!item.field || !item.value || !item.meter) return { state: 'check_form' };
          const input = page.getByLabel(item.field, { exact: true }).filter(visible);
          if (
            (await page.getByText(item.meter, { exact: true }).filter(visible).count()) !== 1 ||
            (await input.count()) !== 1 ||
            (await input.inputValue()) !== item.value
          )
            return { state: 'check_form' };
          ids.push(JSON.stringify([account, period, item.meter, item.field]));
        }
        const submit = page.getByRole('button', { name: label, exact: true }).filter(visible);
        if (ids.some((id) => submitted.has(id))) return { state: 'verify_history' };
        if ((await submit.count()) !== 1 || !(await citizen(page))) return { state: 'check_form' };
        for (const id of ids) submitted.add(id);
        await submit.click({ timeout: 8000 });
        // A browser acknowledgement cannot establish that the utility
        // accepted this period. The agent must read the history separately.
        return { state: 'verify_history' };
      }
      if (action === 'follow') {
        const link = page.getByRole('link', { name: command.label, exact: true }).filter(visible);
        if (!command.label || (await link.count()) !== 1) return { state: 'check_link' };
        await link.click({ timeout: 8000 });
        return await status();
      }
      return handleSiteCommand ? await handleSiteCommand(page, command) : { state: 'unknown_action' };
    } catch {
      // A failed browser call can still have delivered the user's readings.
      // Never retry or include Playwright exceptions with private page text.
      return { state: 'outcome_unknown', retry: false };
    }
  }
  return { handle, close: async () => helper?.close() };
}

export async function startHousingBrowser({ chromium, client, confirm, handleSiteCommand }) {
  if (
    confirm !== true ||
    client?.ownership !== 'caller' ||
    client.browserAccess !== 'full_playwright_context' ||
    !client.controller?.moduleUrl ||
    !client.modulePath
  )
    throw new Error('housing_client_required');
  const esia = await import(pathToFileURL(client.modulePath).href);
  const { openBrowserController } = await import(client.controller.moduleUrl);
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : 'chrome',
    headless: false,
  });
  let cabinet;
  async function onClose() {
    try {
      await cabinet?.close();
    } finally {
      await browser.close();
    }
  }
  try {
    const context = await browser.newContext();
    cabinet = cabinetController(await context.newPage(), client, esia, handleSiteCommand);
    return await openBrowserController(client.controller, { onClose, handle: cabinet.handle });
  } catch {
    await onClose();
    throw new Error('housing_controller_unavailable');
  }
}

// macOS может передать /var вместо /private/var в argv. Сверяем реальную
// точку входа, чтобы отказ не превратился в пустой успешный ответ.
if (process.argv[1] && process.argv[1] !== '-' && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  if (process.argv.length === 3 && process.argv[2] === 'client') {
    process.stdout.write(
      JSON.stringify({ moduleUrl: import.meta.url, cabinetAction: 'cabinet-open' }) + '\n',
    );
  } else {
    process.stderr.write(JSON.stringify(skillFailure({ code: 'SKILL_ARGUMENTS_INVALID' })) + '\n');
    process.exitCode = 2;
  }
}
