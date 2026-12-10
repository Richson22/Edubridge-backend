export const MAX_ADMIN_REMARK_LENGTH = 500;

export function normalizeAdminRemark(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return null;

  const remark = value.trim();
  return remark.length <= MAX_ADMIN_REMARK_LENGTH ? remark : null;
}
