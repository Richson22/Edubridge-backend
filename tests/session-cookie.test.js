import assert from "node:assert/strict";
import test from "node:test";
import { getSessionCookieName, SESSION_COOKIE } from "../src/utils/session-cookie.js";

test("legacy clients without a tab ID keep using the legacy cookie", () => {
  assert.equal(getSessionCookieName(undefined), SESSION_COOKIE);
  assert.equal(getSessionCookieName(""), SESSION_COOKIE);
});

test("each valid browser tab gets a distinct cookie name", () => {
  assert.equal(
    getSessionCookieName("f47ac10b-58cc-4372-a567-0e02b2c3d479"),
    "edubridge_session_f47ac10b58cc4372a5670e02b2c3d479",
  );
  assert.notEqual(
    getSessionCookieName("f47ac10b-58cc-4372-a567-0e02b2c3d479"),
    getSessionCookieName("a3bb189e-8bf9-4888-9912-ace4e6543002"),
  );
});

test("malformed tab IDs are rejected", () => {
  assert.equal(getSessionCookieName("../../session"), null);
  assert.equal(getSessionCookieName("not-a-uuid"), null);
});
