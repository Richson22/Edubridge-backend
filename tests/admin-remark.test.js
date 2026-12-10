import assert from "node:assert/strict";
import test from "node:test";
import { MAX_ADMIN_REMARK_LENGTH, normalizeAdminRemark } from "../src/utils/admin-remark.js";

test("admin remarks are trimmed and support the maximum allowed length", () => {
  assert.equal(normalizeAdminRemark("  Work completed  "), "Work completed");
  assert.equal(normalizeAdminRemark("x".repeat(MAX_ADMIN_REMARK_LENGTH)), "x".repeat(MAX_ADMIN_REMARK_LENGTH));
  assert.equal(normalizeAdminRemark("   "), "");
});

test("admin remarks reject non-strings and values over the limit", () => {
  assert.equal(normalizeAdminRemark(42), null);
  assert.equal(normalizeAdminRemark("x".repeat(MAX_ADMIN_REMARK_LENGTH + 1)), null);
});
