// The pure side of the server's block mirror (docs/sheet-v5.md, "busy-sync"): which Google
// Calendar calls bring the "Time blocks" calendar in line with `blocks` while /plan is closed.
// busy-sync runs it every 10 minutes with the calendar grant it already holds, so a block the
// morning plan auto-approves reaches his calendar without the page being opened. /plan's own
// createMissed and syncGoogle do the same when it opens; claimEvent's guard (gcal_id set only
// while empty) keeps the two from making one block's event twice.
import { blockReminders, googleStep } from "./logic.mjs";

// A block's event, as /plan makes it (api.mjs, createEvent): a private task reads "Busy", and it
// has no alerts while Telegram nudges him.
export const blockEventBody = (title, isPublic, starts_at, ends_at, settings) => ({
  summary: isPublic ? title : "Busy",
  start: { dateTime: starts_at },
  end: { dateTime: ends_at },
  reminders: blockReminders(settings),
});

// The calls, in order: first each gcal_pending row (a shortened block's new end, or a removed
// block's delete), so a replan's old events go before its new ones are made; then one create per
// approved task block with no event that hasn't ended. `blocks` rows carry `tasks(title,public)`;
// a habit block (no task) stays off Google, as on /plan.
export function mirrorSteps({ pending, blocks, now, settings }) {
  const steps = pending.map((p) => (p.ends_at
    ? { kind: "patch", gcal_id: p.gcal_id, body: { end: { dateTime: p.ends_at } } }
    : { kind: "delete", gcal_id: p.gcal_id }));
  for (const b of blocks) {
    if (b.proposed || b.gcal_id || !b.task_id || !b.tasks || googleStep(b, now) !== "create") continue;
    steps.push({ kind: "create", block_id: b.id, body: blockEventBody(b.tasks.title, b.tasks.public, b.starts_at, b.ends_at, settings) });
  }
  return steps;
}

// Google answers 404 or 410 for an event already gone: a delete or patch of it is done.
export const goneAlready = (status) => status === 404 || status === 410;
