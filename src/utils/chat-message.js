export function normalizeChatMessage(value) {
  if (typeof value !== "string") return null;
  const message = value.trim();
  return message.length > 0 && message.length <= 2000 ? message : null;
}
