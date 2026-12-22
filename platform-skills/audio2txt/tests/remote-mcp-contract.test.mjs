import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { remoteMcp } = JSON.parse(readFileSync(new URL("../remote-mcp.json", import.meta.url), "utf8"));

test("Audio2TXT uses the public server and personal OAuth, with no shared credential", () => {
  assert.equal(remoteMcp.endpoint, "https://audio2txt.ru/mcp");
  assert.equal(remoteMcp.transport, "streamable_http");
  assert.equal(remoteMcp.protocolVersion, "2025-03-26");
  assert.deepEqual(remoteMcp.authentication, {
    type: "oauth2_pkce", clientRegistration: "dynamic", scopes: ["cabinet:read", "cabinet:write"],
  });
  assert.deepEqual(remoteMcp.headers, {});
});

test("Editing stays separate from reading and destructive commands keep their local review", () => {
  assert.equal(remoteMcp.schemaVersion, 5);
  const { mode, readTools, writeTools, confirmationTools } = remoteMcp.toolPolicy;
  assert.equal(mode, "exact_with_selective_confirmation");
  assert.equal(new Set([...readTools, ...writeTools]).size, readTools.length + writeTools.length);
  for (const name of ["list_recordings", "get_transcript", "get_export", "preview_catalogue"]) {
    assert.ok(readTools.includes(name));
  }
  for (const name of ["edit_transcript", "rename_recording", "set_sharing", "finish_upload", ...confirmationTools]) {
    assert.ok(writeTools.includes(name));
  }
  // An irreversible audio deletion and an application for public release
  // have consequences beyond the reversible, revision-bound text edits.
  assert.deepEqual(confirmationTools, ["delete_audio", "submit_catalogue"]);
});
