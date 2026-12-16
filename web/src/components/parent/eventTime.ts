// Keep the family's wall-clock time intact. The scheduling service owns the time zone.
export function parseEventTime(value: string): string | null {
  const match = /^(\d{1,2})(?::([0-5]\d))?\s*([ap]\.?m\.?)?$/i.exec(value.trim());
  if (!match) return null;
  const [, hours, minutes, period] = match;
  let hour = Number(hours);
  if (period) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (period[0].toLowerCase() === "p" ? 12 : 0);
  } else if (!minutes || hour > 23) {
    return null;
  }
  return String(hour).padStart(2, "0") + ":" + (minutes ?? "00");
}

export function describeEventTime(normalized: string): string {
  const [hours, minutes] = normalized.split(":");
  const hour = Number(hours);
  return `${normalized} · ${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`;
}
