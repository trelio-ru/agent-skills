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
   in full Playwright**. Use the connected Gosuslugi skill in visible Chromium.
   A missing generic visual wrapper or missing rename CLI is not a reason to
   ask for manual sign-in.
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

   Use `target: 'tracking'` for standalone tracking. Supply the needed bounded
   `handleSiteCommand(page, command)` for other Post UI work. The signed
   module owns `complete-sent-letter` and `rename_tracking_card`. Run one
   long-lived caller, independent of TTY and `write_stdin`. No VM shims,
   cache edits or descriptor files.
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
   after completion read `cabinet-status` in Post's controller.
   `cabinet_verification_required` means the callback returned in the same Page
   and the cabinet is still unverified. Keep the same attempt and read status.
   No unconditional root reload after callback.
   `post_id_return_error` is an error page from Post ID after the return.
   For `post_account_selection_required`, use `cabinet-advance` with
   `accountLabel` equal to the exact known Post account name. Use the user's
   confirmed personal name for personal work. If it does not identify a unique
   visible choice, resolve the identity first. After `post_account_selection_pending`,
   read status in the same session and do not click again.
   After Post confirms access, the command opens the working cabinet in headless
   Chromium and checks access again before closing the original window. If the
   letter cabinet shows «Входящие», use that inbox address for the switch. Start
   work on `cabinet_ready` with `presentation=headless`, using the Page passed to
   `handleSiteCommand`. `cabinet_headless_unavailable` leaves the verified login
   window open and requires reporting the blocker, with no second sign-in.
   For a known number go straight to tracking after the working cabinet is ready.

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
`setup`/`show-login`, then `ready` on return. Reopen the cabinet without a window
in the same browser profile and verify access. In Codex use native takeover
where available. Never pass a visual
browser wrapper as a full Playwright Page. An authorization refusal, uncertain
click/callback or provider timeout does not authorize a second attempt.

For «Чек об оплате», check startup status for `browserEventsSupported`. On older
hosts attach Playwright listeners before clicking (see the Gosuslugi guide).
Read `poll` and check late events with `status --after-sequence` using the last
cursor or 0. Inspect new tabs in the same context. After `download_finished`,
save and verify the file before reporting success or closing the browser.

Keep the caller and helper alive across intermediate reads and human checks,
within their original deadlines. After the verified switch use the same
controller for the working Page. Login state stays in browser memory.
Use `browser-controller close ID` after evidence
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

Choose the tracking title before payment. When Post confirms submission and
the exact outgoing card shows its tracking link, submit
`{action:'complete-sent-letter', track, title}` in the same controller before
downloads or handoff. This single call checks the link, saves the tracking
title and reads it after reload in the same browser context. The outgoing card
stays open for evidence.

`sent_card_complete` gives the verified title. `sent_card_title_pending`
gives an exact track and reason. `sent_card_unverified` means the outgoing card
did not expose a unique official link. Reconcile the same card. For a lost
reply poll the original command ID. For an uncertain title save use the same
action with `verifyOnly:true` before deciding on a retry. Record and report
an unresolved title separately from confirmed payment and sending.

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

For full Playwright, use the built-in controller command
`{action:'rename_tracking_card', track, title}` in a `target:'tracking'`
session. With an already authorized visual tool, search the exact track, open
the matching card's name editor, save once and reload the exact card. Read the
stored label by the rename control.

`match` confirms the name, `saved` confirms persistence. For a lost controller
result poll the same UUID first. After `save_unverified` or unknown completion,
reconcile with `verifyOnly:true` once the editor and pending save have settled.
The old title permits retry only after establishing current state and no pending
save. For unavailable controls inspect the same exact card. Reconcile all
original numbers including failures. Record the verified name in already
authorized evidence after read-back.

## Compatibility

Authorized local browser works on macOS/Windows/Linux. Automatic ESIA needs
assigned Gosuslugi and full Playwright on its supported OS. Files need PDF
tools; payment challenges need a human and a local browser.
