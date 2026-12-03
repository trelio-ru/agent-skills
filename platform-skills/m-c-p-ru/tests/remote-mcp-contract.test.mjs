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

test("m-c-p.ru discovers the account's live catalog and retains its OAuth-only call policy", () => {
  assert.equal(remoteMcp.schemaVersion, 6);
  assert.deepEqual(remoteMcp.toolPolicy, { mode: "server_catalog", confirmationTools: [] });
});
