// Year at a glance (docs/sheet-trident.md): twelve months side by side, days 1–31 down, the
// first prong of the Trident. Pure, so node --test covers it; year-view.mjs draws it.
import { addDays } from "./logic.mjs";

const MONTH = (y, m) => new Date(Date.UTC(y, m, 1)).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const pad = (n) => String(n).padStart(2, "0");

// The first day and the day after the last of the 12 months from `today`'s month.
export function yearSpan(today) {
  const [y, m] = today.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1 + 12, 1));
  return { from: `${y}-${pad(m)}-01`, to: addDays(`${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-01`, -1) };
}

// { months: [{ label, year, days: [{ day, n, weekend, today, past, marks, items }] }] } where a
// month has only its own days (28 to 31). `marks` are year_marks rows ({ from_day, to_day,
// label }); a day lists the labels of those covering it. `items` are the day's due tasks (not
// done: "Due: HW4"; a private one "Due: private task") and academic entries, in that order.
export function yearGrid(today, { marks = [], dues = [], academic = [] } = {}) {
  const [y0, m0] = today.split("-").map(Number);
  const months = [];
  for (let i = 0; i < 12; i++) {
    const y = y0 + Math.floor((m0 - 1 + i) / 12);
    const m = ((m0 - 1 + i) % 12) + 1;
    const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const days = [];
    for (let n = 1; n <= len; n++) {
      const day = `${y}-${pad(m)}-${pad(n)}`;
      const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
      days.push({
        day, n, weekend: wd === 0 || wd === 6, today: day === today, past: day < today,
        marks: marks.filter((k) => k.from_day <= day && day <= k.to_day).map((k) => k.label),
        items: [
          ...dues.filter((t) => t.due === day && !t.done).map((t) => `Due: ${t.public === false ? "private task" : t.title}`),
          ...(academic.find((a) => a.day === day)?.entries ?? []).map((e) => e.title),
        ],
      });
    }
    months.push({ label: MONTH(y, m - 1), year: y, days });
  }
  return { months };
}

// A year mark from the form ({ from_day, to_day, label }), or { error } in words.
export function readMark(v) {
  const label = String(v.label ?? "").replace(/\s+/g, " ").trim();
  const from_day = String(v.from_day ?? "");
  const to_day = String(v.to_day || from_day);
  if (!label || label.length > 60) return { error: "A label of 1 to 60 characters." };
  if (!/^\d{4}-\d\d-\d\d$/.test(from_day) || !/^\d{4}-\d\d-\d\d$/.test(to_day)) return { error: "Pick the dates." };
  if (to_day < from_day) return { error: "The end comes after the start." };
  return { mark: { from_day, to_day, label } };
}
