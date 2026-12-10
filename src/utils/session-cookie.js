export const SESSION_COOKIE = "edubridge_session";

const TAB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getSessionCookieName(tabId) {
  if (tabId === undefined || tabId === "") return SESSION_COOKIE;
  if (typeof tabId !== "string" || !TAB_ID_PATTERN.test(tabId)) return null;
  return `${SESSION_COOKIE}_${tabId.replace(/-/g, "").toLowerCase()}`;
}
