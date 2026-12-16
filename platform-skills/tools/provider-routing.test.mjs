import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// A single exact skill read may be the first result. Both entry points must
// explain the choice before starting a login, even in a mixed release rollout.
const read = (id, path) => readFileSync(new URL(`../${id}/${path}`, import.meta.url), "utf8");
const routing = id => JSON.parse(read(id, "release.json")).release.catalogRouting;

test("Goskey prefers a ready MAX bot for a new request only, before starting a portal session", () => {
  const choice = routing("max-web");
  assert.deepEqual(choice, routing("gosuslugi"));
  assert.deepEqual(choice.searchTerms, ["госключ", "подписать документы", "электронная подпись"]);
  const route = choice.integrationRouting;
  assert.equal(route.operation, "self_send_documents_for_signing");
  assert.equal(route.preferredSkillId, "max-web");
  assert.equal(route.priority, null);
  assert.equal(route.primarySkillId, null);
  assert.deepEqual(route.switchWhen, ["before_submission", "confirmed_not_submitted", "confirmed_cancelled"]);
  assert.equal(route.submittedRequestRouting, "stay_on_original_route");
  assert.equal(route.ambiguousMutationFallback, "forbidden");
  for (const id of route.alternativeSkillIds) {
    const [beforeSetup] = read(id, "SKILL.md").split("account list");
    assert.match(beforeSetup, /без явного выбора канала[\s\S]*max-web[\s\S]*до запуска Госуслуг/u);
    assert.match(beforeSetup, /подписанта и типа подписи, предпочти MAX/u);
    assert.match(beforeSetup, /неизвестного результата оставь в исходном сервисе/u);
    const guide = read(id, id === "max-web" ? "scripts/instruction-guides/part-07.md" : "references/goskey-signing.md");
    assert.match(guide, /предпочти MAX/u);
    assert.doesNotMatch(guide, /без\s+фиксированного приоритета/u);
    assert.match(guide, /подтверждённой\s+неотправки либо отмены/u);
    assert.match(guide, /телефоне[^\n]*выполняет пользователь/u);
  }
});

test("Telegram publishes independent primary and secondary routes with the same fallback boundaries", () => {
  const primary = routing("telegram-mtproto").integrationRouting;
  const secondary = routing("telegram-web").integrationRouting;
  assert.equal(primary.family, secondary.family);
  assert.equal(primary.role, "primary");
  assert.equal(secondary.role, "secondary");
  assert.equal(primary.primarySkillId, "telegram-mtproto");
  assert.equal(secondary.primarySkillId, primary.primarySkillId);
  assert.equal(primary.fallbackSkillId, "telegram-web");
  assert.equal(secondary.fallbackSkillId, null);
  assert.deepEqual([primary.priority, secondary.priority], [100, 200]);
  for (const route of [primary, secondary]) {
    assert.deepEqual(route.fallbackWhen, ["not_configured", "no_access", "needs_reconnect", "unsupported_operation"]);
    assert.equal(route.ambiguousMutationFallback, "forbidden");
    const main = read(route === primary ? primary.primarySkillId : primary.fallbackSkillId, "SKILL.md");
    for (const reason of route.fallbackWhen) assert.ok(main.includes(reason));
    assert.match(main, /без повтора и смены транспорта/u);
  }
});
