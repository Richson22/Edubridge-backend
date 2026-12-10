import assert from "node:assert/strict";
import test from "node:test";
import { normalizeChatMessage } from "../src/utils/chat-message.js";

test("chat messages are trimmed and accept the maximum supported length", () => {
  assert.equal(normalizeChatMessage("  Hello admin  "), "Hello admin");
  assert.equal(normalizeChatMessage("x".repeat(2000)), "x".repeat(2000));
});

test("empty, non-string, and oversized chat messages are rejected", () => {
  assert.equal(normalizeChatMessage("   "), null);
  assert.equal(normalizeChatMessage(42), null);
  assert.equal(normalizeChatMessage("x".repeat(2001)), null);
});
