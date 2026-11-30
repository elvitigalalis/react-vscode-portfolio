// The server's block mirror (src/sheet/block-mirror.mjs): which Google calls busy-sync makes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blockEventBody, goneAlready, mirrorSteps } from "../src/sheet/block-mirror.mjs";

const NOW = new Date("2026-11-30T15:00:00Z");
const task = { title: "HW4", public: true };
const block = (extra = {}) => ({ id: "b1", task_id: "t1", habit_id: null, proposed: false, gcal_id: null,
  starts_at: "2026-11-30T16:00:00Z", ends_at: "2026-11-30T17:00:00Z", tasks: task, ...extra });

test("mirrorSteps: pending moves and deletes go first, then a create per eventless block", () => {
  const steps = mirrorSteps({
    pending: [{ gcal_id: "g1", ends_at: "2026-11-30T15:30:00Z" }, { gcal_id: "g2", ends_at: null }],
    blocks: [block()], now: NOW, settings: {},
  });
  assert.deepEqual(steps.map((s) => s.kind), ["patch", "delete", "create"]);
  assert.deepEqual(steps[0].body, { end: { dateTime: "2026-11-30T15:30:00Z" } });
  assert.equal(steps[2].block_id, "b1");
  assert.equal(steps[2].body.summary, "HW4");
});

test("mirrorSteps: skips proposed, ended, habit and already-mirrored blocks", () => {
  const blocks = [
    block({ id: "p", proposed: true }),
    block({ id: "e", starts_at: "2026-11-30T13:00:00Z", ends_at: "2026-11-30T14:00:00Z" }),
    block({ id: "h", task_id: null, habit_id: "gym", tasks: null }),
    block({ id: "m", gcal_id: "g9" }),
  ];
  assert.deepEqual(mirrorSteps({ pending: [], blocks, now: NOW, settings: {} }), []);
});

test("mirrorSteps: a block under way still gets its event", () => {
  const steps = mirrorSteps({ pending: [], blocks: [block({ starts_at: "2026-11-30T14:30:00Z" })], now: NOW, settings: {} });
  assert.equal(steps.length, 1);
});

test("blockEventBody: a private task reads Busy, and Telegram turns the alerts off", () => {
  const body = blockEventBody("Therapy", false, "a", "b", { nudges_on: true, telegram_chat_id: 1 });
  assert.equal(body.summary, "Busy");
  assert.deepEqual(body.reminders, { useDefault: false, overrides: [] });
  assert.deepEqual(blockEventBody("HW", true, "a", "b", {}).reminders, { useDefault: true });
});

test("goneAlready: 404 and 410 mean the event is already gone", () => {
  assert.ok(goneAlready(404) && goneAlready(410) && !goneAlready(500));
});
