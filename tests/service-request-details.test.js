import assert from "node:assert/strict";
import test from "node:test";
import { normalizeEditableRequestDetails } from "../src/utils/service-request-details.js";

test("request edits preserve existing fields while updating their values", () => {
  const current = { regNo: "123", examYear: "2025" };
  const updated = { regNo: "456", examYear: "2026" };

  assert.deepEqual(normalizeEditableRequestDetails(updated, current), updated);
});

test("request edits reject added fields, nested values, and oversized details", () => {
  assert.equal(
    normalizeEditableRequestDetails({ regNo: "123", extra: "not allowed" }, { regNo: "123" }),
    null,
  );
  assert.equal(
    normalizeEditableRequestDetails({ regNo: { value: "123" } }, { regNo: "123" }),
    null,
  );
  assert.equal(
    normalizeEditableRequestDetails({ regNo: "x".repeat(50001) }, { regNo: "123" }),
    null,
  );
});
