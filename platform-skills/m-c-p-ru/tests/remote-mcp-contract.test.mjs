import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { remoteMcp } = JSON.parse(readFileSync(new URL("../remote-mcp.json", import.meta.url), "utf8"));

test("m-c-p.ru binds site access to the provider's personal OAuth", () => {
  assert.equal(remoteMcp.endpoint, "https://m-c-p.ru/mcp");
  assert.equal(remoteMcp.transport, "streamable_http");
  assert.equal(remoteMcp.protocolVersion, "2025-03-26");
  assert.deepEqual(remoteMcp.authentication, {
    type: "oauth2_pkce",
    clientRegistration: "dynamic",
    scopes: ["sites:read", "sites:write", "forms:read"],
  });
  assert.deepEqual(remoteMcp.headers, {});
});

test("m-c-p.ru requires a fresh confirmation for every operation that can change site state", () => {
  const { readTools, writeTools, mode } = remoteMcp.toolPolicy;
  assert.equal(remoteMcp.schemaVersion, 3);
  assert.equal(mode, "exact_with_confirmed_writes");
  assert.deepEqual(readTools, ["account_quota", "list_leads", "list_sites", "list_versions"]);
  assert.deepEqual(writeTools, [
    "configure_form",
    "create_site",
    "create_upload",
    "prepare_domain",
    "publish_version",
    "stage_version",
    "verify_domain",
  ]);
});
