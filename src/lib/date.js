function toISODateLocal(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseISODateLocal(isoDate) {
  if (typeof isoDate !== "string") return null;
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);

  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
}

function dayDiffFromToday(isoDate) {
  if (!isoDate) return null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const target = parseISODateLocal(isoDate) || new Date(isoDate);
  if (Number.isNaN(target.getTime())) return null;
  target.setHours(0, 0, 0, 0);

  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

function parseMessageDate(value) {
  if (!value) return 0;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 0;
  return parsed.getTime();
}

module.exports = {
  toISODateLocal,
  parseISODateLocal,
  dayDiffFromToday,
  parseMessageDate,
};
