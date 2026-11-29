---
name: russian-post-registered-mail
description: Prepare, send and track Russian Post electronic registered letters, rename new or sent tracking cards and preserve evidence through the official browser UI. Automatic ESIA login belongs to the current Gosuslugi skill.
metadata:
  catalog_title: "Заказные письма Почты России"
  catalog_description: "Готовит, оплачивает, отправляет и отслеживает электронные заказные письма через zakaznoe.pochta.ru с ЕСИА, сохраняет трек-номер, чек, копию письма и доказательства доставки. Используй для официальных отправлений Почты России."
---

# Электронные заказные письма Почты России

## Completion criteria – check before leaving Post

Before another letter, signing/court filing, handoff or browser cleanup,
complete the card check or record the observed blocker and next step.

Before reporting completion, ask **yourself, not the user**:

1. Account for every tracking number, part and pending payment. Resolve an
   ambiguous submit before any repeat.
2. **«Все ли отправленные письма переименованы и проверены после перезагрузки карточек?»**
   Match the exact number before edit. Use the user title or
   `Адресат – краткая цель – объект` with `N из M` for parts. Save, reload
   exact card and read persisted title. PDF name, input or toast alone proves nothing.
3. Preserve official copy, receipt/available confirmation and number. Check
   downloads for readability, number/date/recipient.
4. Report each verified title or exact blocker. Without title read-back,
   mark renaming incomplete.

Before waiting, handoff or compaction retain numbers, intended titles and
verified/pending results in authorized notes. After lost context, reload this
skill and reconcile that full set.

## Scope and safety

Use official `https://zakaznoe.pochta.ru/` and `pochta.ru` tracking, exact
addressee and approved files. Electronic mail does not replace required paper
original, enclosure inventory, declared-value letter or paper delivery notice.
If legal sufficiency/method is unclear, ask before payment or sending.

Use the official local browser UI. Post owns its pages, forms and readiness.
Gosuslugi handles ESIA only. Do not use its `start`/`page` for Post.

## Choose the browser before opening Post

1. Reuse this conversation's verified signed-in tab or the one the user chose.
   Check access from visible UI. Never search personal browser profiles or
   relogin merely to rename.
2. For a new authorized sign-in, start **Post's cabinet command with Gosuslugi
   in full Playwright**. A missing/failed Codex in-app browser, generic visual
   wrapper or missing rename CLI is not a reason to ask the person to sign in.
   Skip the generic browser when starting a new automatic session.
3. Offer manual sign-in only on explicit choice or established unavailability
   of the automatic route. Name the exact reason. If ESIA asks for Touch ID,
   SMS/push, CAPTCHA or another human action, request only that step in the
   same bound window. Check status and resume the same attempt.

Use visible controls and exact track search. Never construct hidden card, API
or OAuth URLs. Do not inspect/copy cookies, tokens, storageState or profiles.

## Open the cabinet with Gosuslugi

Check authorization for the exact Post site; reuse permission from the
cabinet-dependent request. Ask only if permission is missing. The `confirm`
flag records that authorization. Extra consent, payment and sending stay separate.

1. Load `gosuslugi` with `get_agent_skill(sections=[instructions,execution])`
   in this exact company/project. Use the confirmed local account and read its
   required guides. Run `client` through its exact `runtimeExecution.localAction`.
   Automatic cabinet requires Gosuslugi >=4.6.3 and host >=3.36.9.
2. Run Post's `client` using Post's own `runtimeExecution.localAction`. Import
   its verified `moduleUrl` in ordinary Node.js. Use full Playwright Chromium
   from `load_workspace_dependencies` or the documented runtime. Start the
   caller once with the exact Gosuslugi client object in memory:

```js
const { startPostBrowser } = await import(postClient.moduleUrl);
await startPostBrowser({
  chromium, client: gosuslugiClient, target: 'letters', confirm: true,
  handleSiteCommand, // Caller-owned Post operations on the same Page after return.
});
```

   Use `target: 'tracking'` for tracking. Supply the needed bounded
   `handleSiteCommand(page, command)` for normal Post UI work, including
   `rename_tracking_card` below. Run one long-lived caller, independent of TTY
   and `write_stdin`. No VM shims, cache edits or descriptor files.
3. Use the Gosuslugi controller and same bound account from its `client` as
   documented in `guidePath`. Check `browser-controller status ID`, then
   `browser-controller submit ID REQUEST_UUID` with
   `parameters.skillInput={action:'cabinet-open'}`. Poll the same UUID.
   The command opens the exact Post origin and attaches the ESIA helper before
   clicking the visible «Войти». For tracking it uses the separate «Госуслуги»
   button on Post ID in the same Page. If Post ID loads after the result, use
   `cabinet-advance` once at that observed stage. `cabinet-status` is read-only.
4. For `esia_authorization_required`, pass `request.arguments` once to the same
   verified Gosuslugi `authorize`. Read that session's status for human actions;
   after completion read `cabinet-status` in Post's controller. Only
   `cabinet_ready` or verified cabinet UI proves access.
   `cabinet_verification_required` means the callback returned in the same Page
   and needs visible cabinet read-back. Never treat public links or the callback
   alone as readiness. No unconditional root reload after callback; use visible
   navigation. For a known number go straight to tracking in the same Page,
   including after a return to `/account`.

Never expose auth DOM/screenshots, passwords, OTP, OAuth code/state or network
bodies. Return bounded working data (<8 KiB UTF-8) and reason/stage only for
errors. Preserve exact session and request IDs. Lost reply: poll the same UUID.
`sign_in_unresolved`, `outcome_unknown` or lack of request after a click
requires read-back of that attempt, never a fresh login, transport switch or
another click. Report the observed stage. After verified signed-out tracking,
a fresh helper in the same context still needs the existing auth contract.

### Manual sign-in and cleanup

Manual is available when chosen, when a required skill/account/Playwright is
confirmed unavailable, or on `manual_fallback_available` before dispatch.
Name the code/reason and step. For the generic Trelio browser use
`setup`/`show-login`, then `ready` on return and verify the cabinet in that
window. In Codex use native takeover where available. Never pass a visual
browser wrapper as a full Playwright Page. An authorization refusal, uncertain
click/callback or provider timeout does not authorize a second attempt.

For evidence links such as «Чек об оплате», use the startup status flag
`browserEventsSupported`. If absent, subscribe in Playwright before clicking,
as described in the Gosuslugi client guide. On a supported host inspect events
in the same command's `poll`. For `page_opened`, inspect the new page in the
same context. Follow `download_started` through `download_finished` and verify
a local save before reporting a file. Read late observations with
`status --after-sequence NEXT_SEQUENCE`. If the poll has no cursor, use the
last status cursor (0 for the first read). A click alone only confirms dispatch.
Check its result before trying a different source or closing the browser.

Keep the caller and helper alive across intermediate reads and human checks,
within their original deadlines. Repair UI in the same admitted Page. Do not
reconstruct old Post ID state or attach a new channel to a denied terminal.
Login stays in caller memory. Use `browser-controller close ID` after evidence
and card checks, cancellation or terminal blocker. Cleanup closes only the
helper and caller-owned browser.

## Preparation and delivery notice

Preparation checks PDF and fills draft only. Track the official card and history.

Establish recipient, basis, address and deadline from primary evidence. List
attachments and add a cover sheet when contents need proof. Prefer one ordered
PDF, all pages checked at A4 without cropping, with a readable filename. Check
live limits; split into minimum parts labeled `Письмо N из M`.

For claims/demands and other legally significant letters needing delivery proof,
default to «Юридически значимое электронное уведомление о вручении» unless user
chose another method. This separate electronically signed evidence does not
replace inventory or required paper original.
[Official description](https://info.pochta.ru/support/post-rules/yuridicheski-znachimoe).
If necessity/suitability is unclear, ask once before pay/send. Continue document/
draft while waiting; silence is not consent. No reconfirming decided choice.
Verify option in fresh form and include price in total. If unavailable, explain
and ask how to proceed; never silently omit it. After delivery download notice
with exact-number evidence; card status is not that file.

## Review, pay and send

Use personal profile unless organizational was requested. Select «Себя» for sending in the user's name
and verify sender form. Check the actual transition. A separate offer, enabling
receiving, wider access, recovery or unexpected identity needs user review.

Verify sender, recipient, postcode/normalized address, filenames/pages/part order,
delivery notice and total. Show sender, addressee, purpose, files, pages and full
cost before payment. Exact approved letter includes ordinary postage up to
**300 ₽**; higher price or any changed field needs new confirmation. Never
store/extract card details; card input, 3-D Secure and SMS/push belong to user.
After ambiguous response check status/number; no automatic payment/submit retry.

## Delivery status

`Готово к вручению`, `Хранится`, `Ожидает в отделении` are not delivery. Confirm
only current `Вручено` or dated delivery history. After successful submit record
date, addressee, number, cost, part. Check sent filename and apply the completion
criteria above to every number. Delivery itself is a separate outcome: sending,
renaming and preserved evidence do not prove that the addressee received it.

## Fix already sent letters

Recover numbers and names from evidence. Only when the track is unknown, find
the outgoing letter by recipient/date/document. Ask about ambiguous numbers
while continuing exact ones. Never resend/pay to rename.

For full Playwright, install this handler in the live caller before starting its
controller. Dispatch `{action:'rename_tracking_card', track, title}` once per
card to `renameTrackingCard(page, command)`. Use the same UI sequence in an
already authorized browser tool when full Playwright is unavailable.

```javascript
async function renameTrackingCard(page, { track, title, verifyOnly = false }) {
  if (typeof track !== 'string' || !/^[A-Z0-9]{1,32}$/.test(track = track.trim().toUpperCase()) ||
      typeof title !== 'string' || !(title = title.trim()) || /[\r\n]/.test(title)) {
    return { state: 'invalid_input' };
  }
  const url = 'https://www.pochta.ru/tracking';
  const isTracking = () => page.url().split(/[?#]/)[0].replace(/\/$/, '') === url;
  const isPost = () => ['https://www.pochta.ru', 'https://pochta.ru',
    'https://zakaznoe.pochta.ru'].includes(new URL(page.url()).origin);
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
      return target.origin === 'https://www.pochta.ru' &&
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
```

`match` confirms the name, `saved` confirms persistence. For a lost controller
result poll the same UUID first. After `save_unverified` or unknown completion,
reconcile with `verifyOnly:true` once the editor and pending save have settled.
The old title permits retry only after establishing current state and no pending
save. For unavailable controls inspect the same exact card; do not infer auth
failure. Reconcile all original numbers including failures. Record the verified
name in already authorized evidence after read-back.

## Compatibility

Authorized local browser works on macOS/Windows/Linux. Automatic ESIA needs
assigned Gosuslugi and full Playwright on its supported OS. Files need PDF
tools; payment challenges need a human and a local browser.
