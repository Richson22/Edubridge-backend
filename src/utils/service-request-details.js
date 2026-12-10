const MAX_DETAILS_BYTES = 50000;

export function normalizeEditableRequestDetails(input, currentDetails) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;

  const currentKeys = Object.keys(currentDetails || {});
  const inputKeys = Object.keys(input);
  if (
    currentKeys.length !== inputKeys.length ||
    currentKeys.some((key) => !Object.prototype.hasOwnProperty.call(input, key))
  ) {
    return null;
  }

  if (Object.values(input).some((value) =>
    typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean"
  )) {
    return null;
  }

  const serialized = JSON.stringify(input);
  if (Buffer.byteLength(serialized) > MAX_DETAILS_BYTES) return null;
  return JSON.parse(serialized);
}
