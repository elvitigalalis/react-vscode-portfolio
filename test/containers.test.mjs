// Containers, the ideal week (src/sheet/containers.mjs, docs/sheet-trident.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { containerLine, containerSteps, containerSummary, dayContainers, fillContainers, readContainer } from "../src/sheet/containers.mjs";

const TODAY = "2026-11-30"; // a Monday
const TZ = "America/New_York";
const deep = { id: "d", name: "Deep work", days: [2, 3, 4, 5], starts: "09:00:00", ends: "12:00:00", kind: "deep", position: 0 };
const light = { id: "l", name: "Admin", days: [2], starts: "14:00:00", ends: "15:00:00", kind: "light", position: 1 };

test("containerLine and readContainer", () => {
  assert.equal(containerLine(deep), "Deep work · Tue, Wed, Thu, Fri · 9:00 am–12:00 pm · deep work");
  assert.deepEqual(readContainer({ name: " Deep  work ", days: ["4", "2"], starts: "09:00", ends: "12:00", kind: "deep" }),
    { container: { name: "Deep work", days: [2, 4], starts: "09:00", ends: "12:00", kind: "deep" } });
  assert.match(readContainer({ name: "x", days: [], starts: "09:00", ends: "12:00" }).error, /day/);
  assert.match(readContainer({ name: "x", days: ["1"], starts: "09:00", ends: "09:15" }).error, /30 minutes/);
});

test("dayContainers: the weekday's containers by start", () => {
  assert.deepEqual(dayContainers([light, deep], "2026-12-01").map((c) => c.id), ["d", "l"]);
  assert.deepEqual(dayContainers([light, deep], TODAY), []);
});

test("fillContainers: light tasks to light containers, the rest to deep, split when one fills", () => {
  const conts = dayContainers([deep, light], "2026-12-01");
  const out = fillContainers(conts, [
    { task_id: "a", minutes: 150 }, { task_id: "m", minutes: 30 }, { task_id: "b", minutes: 60, over_min: 0 },
  ], (id) => id === "m");
  assert.deepEqual(out.get("d"), [{ task_id: "a", minutes: 150 }, { task_id: "b", minutes: 30 }]);
  assert.deepEqual(out.get("l"), [{ task_id: "m", minutes: 30 }, { task_id: "b", minutes: 30 }]);
});

test("containerSummary: titles, private ones counted, the name alone when empty", () => {
  const tasks = new Map([["a", { title: "HW4", public: true }], ["p", { title: "Therapy", public: false }]]);
  assert.equal(containerSummary("Deep work", [{ task_id: "a" }, { task_id: "p" }], tasks), "Deep work · HW4, 1 private");
  assert.equal(containerSummary("Deep work", [], tasks), "Deep work");
  assert.equal(containerSummary("D", [{ task_id: "a" }], new Map([["a", { title: "x".repeat(200), public: true }]])).length, 100);
});

test("containerSteps: creates the week ahead, retitles, deletes removed and today's once blocked, forgets the past", () => {
  const tasks = [{ id: "a", title: "HW4", public: true }];
  const alloc = [{ task_id: "a", day: "2026-12-01", minutes: 60, over_min: 0 }];
  const steps = containerSteps({ containers: [deep], alloc, tasks, existing: [], today: TODAY, timeZone: TZ, todayBlocked: false });
  assert.deepEqual(steps.map((s) => `${s.kind} ${s.day}`), ["create 2026-12-01", "create 2026-12-02", "create 2026-12-03", "create 2026-12-04"]);
  assert.equal(steps[0].summary, "Deep work · HW4");
  assert.equal(steps[0].starts_at, "2026-12-01T14:00:00.000Z");

  const existing = [
    { container_id: "d", day: "2026-12-01", gcal_id: "g1", summary: "Deep work" },
    { container_id: "d", day: "2026-12-02", gcal_id: "g2", summary: "Deep work" },
    { container_id: "gone", day: "2026-12-03", gcal_id: "g3", summary: "Old" },
    { container_id: "d", day: TODAY, gcal_id: "g4", summary: "Deep work" },
    { container_id: "d", day: "2026-11-27", gcal_id: "g5", summary: "Deep work" },
  ];
  const s2 = containerSteps({ containers: [deep], alloc, tasks, existing, today: TODAY, timeZone: TZ, todayBlocked: true });
  const kinds = s2.map((s) => `${s.kind} ${s.gcal_id ?? s.day}`);
  assert.deepEqual(kinds, ["retitle g1", "delete g3", "delete g4", "forget g5", "create 2026-12-03", "create 2026-12-04"]);
  assert.equal(s2[0].summary, "Deep work · HW4");
  const s3 = containerSteps({ containers: [deep], alloc: [], tasks, existing: existing.slice(3, 4), today: TODAY, timeZone: TZ, todayBlocked: false });
  assert.ok(!s3.some((s) => s.gcal_id === "g4"), "today's stays until today's blocks are in");
});

// --- read_planner (proposal.mjs, planSnapshot) ---------------------------------------------------

test("planSnapshot: plan_day's containers, and a quest's task first with its area", async () => {
  const { planSnapshot } = await import("../src/sheet/proposal.mjs");
  const settings = { id: true, time_zone: TZ, interests: null, busy_as_of: null };
  const rows = (extra = {}) => ({ settings, tasks: [], blocks: [], busy: [], days: [], campus: [], proposal: null, needsOpen: [], accounts: [], ...extra });
  const tue = new Date("2026-12-01T11:07:00Z"); // 6:07 am on Tuesday Dec 1
  const tasks = [
    { id: "x", title: "Laundry", day: "2026-12-01", done: false },
    { id: "q", title: "Call Nani", day: "2026-12-03", done: false },
  ];
  const snap = planSnapshot(rows({ containers: [deep, light], tasks, quests: [{ day: "2026-12-01", area: "people", task_id: "q" }] }), tue);
  assert.deepEqual(snap.containers, [
    { name: "Deep work", from: "09:00", to: "12:00", kind: "deep" },
    { name: "Admin", from: "14:00", to: "15:00", kind: "light" },
  ]);
  assert.deepEqual(snap.tasks.map((t) => [t.id, t.quest ?? null]), [["q", "people"], ["x", null]]);
  assert.deepEqual(planSnapshot(rows(), tue).containers, []);
});
