// Containers, the ideal week (docs/sheet-trident.md): recurring "containers of time", such as
// Deep work Tue–Fri 9–12, that the morning plan fills with tasks of their kind, and that busy-sync
// puts on the "Time blocks" calendar for the 7 days after today, each titled with the tasks
// horizon planning has for that day. Pure, so node --test covers it; /plan, planSnapshot and
// busy-sync share it.
import { addDays, formatClock, zonedIso } from "./logic.mjs";
import { dayWords } from "./habits.mjs";

export const KINDS = { deep: "deep work", light: "light work" };
export const AHEAD_DAYS = 7;
const SUMMARY_MAX = 100;

const isoWeekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
const toMin = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; };

// "Deep work · Tue, Wed, Thu, Fri · 9:00 am–12:00 pm · deep work"
export const containerLine = (c) =>
  `${c.name} · ${dayWords(c.days)} · ${formatClock(toMin(c.starts))}–${formatClock(toMin(c.ends))} · ${KINDS[c.kind] ?? c.kind}`;

// The form's values ({ name, days: ["1".."7"], starts, ends: "HH:MM", kind }) as a containers row,
// or { error } in words. The table checks it all again.
export function readContainer(v) {
  const name = String(v.name ?? "").replace(/\s+/g, " ").trim();
  const days = [...new Set((v.days ?? []).map(Number))].sort((a, b) => a - b);
  if (name.length < 1 || name.length > 40) return { error: "A name of 1 to 40 characters." };
  if (!days.length || days.some((d) => !(d >= 1 && d <= 7))) return { error: "Pick at least one day." };
  if (!/^\d\d:\d\d/.test(v.starts ?? "") || !/^\d\d:\d\d/.test(v.ends ?? "")) return { error: "Set a start and an end." };
  if (toMin(v.ends) - toMin(v.starts) < 30) return { error: "End at least 30 minutes after the start." };
  const kind = v.kind === "light" ? "light" : "deep";
  return { container: { name, days, starts: v.starts.slice(0, 5), ends: v.ends.slice(0, 5), kind } };
}

// The containers on `day`'s weekday, by start: [{ id, name, from: "HH:MM", to, kind }].
export const dayContainers = (containers, day) => (containers ?? [])
  .filter((c) => (c.days ?? []).includes(isoWeekday(day)))
  .sort((a, b) => toMin(a.starts) - toMin(b.starts) || (a.position ?? 0) - (b.position ?? 0))
  .map((c) => ({ id: c.id, name: c.name, from: String(c.starts).slice(0, 5), to: String(c.ends).slice(0, 5), kind: c.kind }));

// A day's planned minutes in its containers: `allocs` are that day's horizon_alloc rows in plan
// order ({ task_id, minutes, over_min }), `light(task_id)` says a task is light. Light tasks go
// to light containers first, the rest to deep ones, each then to any container with room, in
// container order, a task split across containers when one fills. Map id → [{ task_id, minutes }].
export function fillContainers(conts, allocs, light = () => false) {
  const room = new Map(conts.map((c) => [c.id, toMin(c.to) - toMin(c.from)]));
  const out = new Map(conts.map((c) => [c.id, []]));
  for (const a of allocs) {
    let left = (a.minutes ?? 0) - (a.over_min ?? 0);
    const want = light(a.task_id) ? "light" : "deep";
    const order = [...conts.filter((c) => c.kind === want), ...conts.filter((c) => c.kind !== want)];
    for (const c of order) {
      if (left <= 0) break;
      const take = Math.min(left, room.get(c.id));
      if (take <= 0) continue;
      room.set(c.id, room.get(c.id) - take);
      out.get(c.id).push({ task_id: a.task_id, minutes: take });
      left -= take;
    }
  }
  return out;
}

// A container event's title: "Deep work · HW4, OS project", a private task counted as
// "1 private", at most 100 characters. An empty container keeps its name alone.
export function containerSummary(name, items, tasks) {
  const titles = [];
  let hidden = 0;
  for (const { task_id } of items) {
    const t = tasks.get(task_id);
    if (!t) continue;
    if (t.public) titles.push(t.title); else hidden++;
  }
  if (hidden) titles.push(`${hidden} private`);
  const s = titles.length ? `${name} · ${titles.join(", ")}` : name;
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s;
}

// What busy-sync does to the container events, given every container, the horizon_alloc rows
// from tomorrow on (plan order), the tasks ({ id, title, public, light }), the container_events
// rows, today, the time zone and whether today has an approved task block. Each of the 7 days
// after today gets one event per container, created or retitled; one no longer wanted (its
// container removed) is deleted; today's goes once today's own blocks are in, since those are
// the plan now; an older day's row is forgotten, its event left as a record.
export function containerSteps({ containers, alloc, tasks, existing, today, timeZone, todayBlocked }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const want = new Map();
  for (let i = 1; i <= AHEAD_DAYS; i++) {
    const day = addDays(today, i);
    const conts = dayContainers(containers, day);
    if (!conts.length) continue;
    const filled = fillContainers(conts, alloc.filter((a) => a.day === day), (id) => Boolean(byId.get(id)?.light));
    for (const c of conts) {
      want.set(`${c.id}|${day}`, {
        container_id: c.id, day,
        summary: containerSummary(c.name, filled.get(c.id), byId),
        starts_at: zonedIso(day, toMin(c.from), timeZone),
        ends_at: zonedIso(day, toMin(c.to), timeZone),
      });
    }
  }
  const steps = [];
  const have = new Set();
  for (const e of existing) {
    const key = `${e.container_id}|${e.day}`;
    have.add(key);
    const w = want.get(key);
    if (e.day < today) steps.push({ kind: "forget", ...pick(e) });
    else if (e.day === today) { if (todayBlocked) steps.push({ kind: "delete", ...pick(e) }); }
    else if (!w) steps.push({ kind: "delete", ...pick(e) });
    else if (w.summary !== e.summary) steps.push({ kind: "retitle", ...pick(e), summary: w.summary });
  }
  for (const [key, w] of want) if (!have.has(key)) steps.push({ kind: "create", ...w });
  return steps;
}

const pick = (e) => ({ container_id: e.container_id, day: e.day, gcal_id: e.gcal_id });

// The Google event of a container: no alerts, since it is a plan for the week, not a nudge.
export const containerEventBody = (w) => ({
  summary: w.summary,
  start: { dateTime: w.starts_at },
  end: { dateTime: w.ends_at },
  description: "A container from your ideal week in The Sheet. Its tasks follow the plan and may change.",
  reminders: { useDefault: false, overrides: [] },
});
