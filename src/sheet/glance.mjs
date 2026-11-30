// /plan at a glance (docs/sheet-glance.md, "Contracts → Pure functions"): what the page draws
// instead of writing out in words. Pure, so node --test covers it.
import { freeFood } from "./campus.mjs";
import { atRisk, minutesOn, weekStart } from "./logic.mjs";

// --- Sources and due levels (G2) ---------------------------------------------------------

// A task's source, for its edge colour and icon: Brightspace, GitHub and Jira (v5 SRC1) first,
// then the #campus tag.
const SOURCE_KINDS = { brightspace: "course", github: "github", jira: "jira" };
export const sourceOf = (task) => SOURCE_KINDS[task.source] ?? (task.tag === "campus" ? "campus" : null);

// The day's campus chip: how many events, and how many with free food.
export const campusSummary = (events) => ({ n: events.length, food: events.filter(freeFood).length });

// How loudly a due date shows: 'overdue' once its day has passed, 'risk' while atRisk holds,
// else null. A done task is neither. `horizon` is its horizon_state row, if any (atRisk).
export function dueLevel(task, blocks, today, timeZone, horizon = null) {
  if (task.done || !task.due) return null;
  if (task.due < today) return "overdue";
  return atRisk(task, blocks, today, timeZone, horizon) ? "risk" : null;
}

// --- Load and free time, drawn (G3) ------------------------------------------------------

// A day's load as a bar: `pct` of capacity for drawing (capped at 100), and `level` by load's
// rule on the raw minutes.
export function loadShare(minutes, capacity) {
  if (capacity <= 0) return minutes > 0 ? { pct: 100, level: "over" } : { pct: 0, level: "ok" };
  const level = minutes > capacity ? "over" : minutes >= capacity * 0.85 ? "near" : "ok";
  return { pct: Math.min(100, Math.round((100 * minutes) / capacity)), level };
}

// Over-commit (docs/sheet.md, "Over-commit note"): the minutes still planned on a day, its undone
// tasks' estimates plus the part between `nowMs` and `endMs` (shutdown) of each block no estimate
// already counts (a habit block, or a block on a task with no estimate). Proposed blocks don't count.
export function plannedLeft(tasks, blocks, nowMs, endMs = Infinity) {
  const counted = new Set(tasks.filter((t) => t.done || t.est_min).map((t) => t.id));
  const est = tasks.filter((t) => !t.done).reduce((s, t) => s + (t.est_min ?? 0), 0);
  return blocks.filter((b) => !b.proposed && !counted.has(b.task_id)).reduce((s, b) =>
    s + Math.max(0, Math.round((Math.min(endMs, Date.parse(b.ends_at)) - Math.max(nowMs, Date.parse(b.starts_at))) / 60_000)), est);
}

// The note's numbers when `planned` is more than `room`, the day's capacity (planner.mjs
// dayCapacity: the free time left before shutdown, held to the workload cap, as Plan today's
// header reads it), else null. Room is rounded to a quarter hour first, since the note says
// "about", so it never reads "Planned 6h · about 6h free".
export function overCommit(planned, room) {
  const about = Math.round(room / 15) * 15;
  return planned > about ? { planned, room: about } : null;
}

// A day's strip: busy events and blocks as percentages of the window `from`–`to` (minutes past
// midnight), rounded to 0.1 and sorted by start. Parts outside the window are clipped and
// anything wholly outside is dropped; all-day and free events are left out. Overlaps stay
// separate segments.
export function stripSegments(events, blocks, day, timeZone, from = 7 * 60, to = 23 * 60) {
  const pct = (m) => Math.round((1000 * (m - from)) / (to - from)) / 10;
  const parts = [
    ...events.filter((e) => !e.allDay && e.busy !== false).map((e) => [e, "busy"]),
    ...blocks.map((b) => [b, b.proposed ? "proposed" : "block"]),
  ];
  return parts.flatMap(([x, kind]) => {
    const a = Math.max(from, minutesOn(x.starts_at, day, timeZone));
    const b = Math.min(to, minutesOn(x.ends_at, day, timeZone));
    return b > a ? [{ from: pct(a), to: pct(b), kind }] : [];
  }).sort((x, y) => x.from - y.from);
}

// A day's window for the strip and Plan today's timeline, in minutes past midnight on whole
// hours: from `open` (when his day starts, after his wake) to an hour past `shutdown`, grown to
// hold every span already on the day ({ start, end }, a block or a timed event), so nothing on
// the day is ever out of sight. Kept within 0 and 2 am the next day.
export function dayWindow(open, shutdown, spans = []) {
  const from = Math.min(open, ...spans.map((s) => s.start));
  const to = Math.max(shutdown + 60, ...spans.map((s) => s.end));
  return { from: Math.max(0, Math.floor(from / 60) * 60), to: Math.min(26 * 60, Math.ceil(to / 60) * 60) };
}

// --- feedAlert (G4: the top bar's Feed failed chip) ------------------------------------------

// How often each feed's cron job reads it, in minutes (supabase/schema.sql: sheet-mail every 5,
// sheet-busy (freebusy and its block mirror) and sheet-oura every 10, sheet-hevy every 15, the rest hourly).
const FEED_EVERY = { gmail: 5, freebusy: 10, blocks: 10, oura: 10, hevy: 15 };
const STALE_AFTER = 3; // missed reads before a feed counts as stuck (research R6)

// The sources whose last read failed, in row order. ok null means not read yet (or not
// connected), not failed. Given `now` (ms), a feed whose last read worked but is over 3× its
// interval old counts too: a sync that stops running stays "ok" forever otherwise.
export const feedAlert = (feedRows, now = null) => feedRows.filter((f) => f.ok === false
  || (now != null && f.ok === true && f.fetched_at
    && now - new Date(f.fetched_at).getTime() > STALE_AFTER * (FEED_EVERY[f.source] ?? 60) * 60_000)).map((f) => f.source);

// --- openView (research U16: Telegram buttons open the right view) --------------------------

// The view a link asks /plan to open (?open=plan|shutdown|needs, from Telegram's buttons), and
// the query without it, so a reload doesn't open it again. Any other value opens nothing.
const VIEWS = new Set(["plan", "shutdown", "needs"]);
export function openView(search) {
  const q = new URLSearchParams(search);
  const v = q.get("open");
  q.delete("open");
  const rest = q.toString();
  return { view: VIEWS.has(v) ? v : null, search: rest ? `?${rest}` : "" };
}

// --- followToday (coming back the next day) -------------------------------------------------

// A tab left open overnight (iOS keeps it alive) comes back still on yesterday: the phone's one
// day and, on a Monday, last week. When the day changed since the last load and the day on
// screen was that day's today, the week and the day on screen move to the new today. A day he
// stepped to himself stays. Returns the new { week, focus }, or null to leave them.
export function followToday({ week, focus }, loadedDay, today) {
  if (!loadedDay || today === loadedDay || focus !== loadedDay) return null;
  return { week: weekStart(today), focus: today };
}

// --- settingsOpen (research U12: Settings you can jump to) -----------------------------------

// Which of Settings' groups start open, in `groups` order. On a wide screen all of them, so the
// index only scrolls; on a phone (`narrow`) only `section`, the one asked for (the Feed failed
// chip asks for "status"), so the dialog opens on it and not a long scroll.
export const settingsOpen = (groups, section, narrow) => groups.map((g) => !narrow || g === section);
