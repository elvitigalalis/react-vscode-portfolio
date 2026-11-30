// Horizon planning, part 2, on /plan (docs/sheet-horizon.md, "Part 2", 6): the state chip and
// the one quiet line per task (R11), worked out without the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { duePill, horizonChip, horizonLine } from "../src/sheet/horizon-view.mjs";

const TODAY = "2026-11-05"; // a Thursday
const alloc = (day, minutes, over_min = 0) => ({ task_id: "os", day, minutes, over_min });
const st = (extra = {}) => ({ state: "on_track", remaining_min: 240, short_min: 0, finish_day: "2026-11-07", ...extra });

test("horizonLine: what is left, the days it is on, and when it is done", () => {
  const a = [alloc("2026-11-05", 60), alloc("2026-11-06", 90), alloc("2026-11-07", 90)];
  assert.equal(horizonLine(st(), a, "2026-11-09", TODAY), "4h left · today 1h, Fri 1h30, Sat 1h30 · finishes Sat, 2 days early");
  assert.equal(horizonLine(st({ finish_day: "2026-11-09" }), a, "2026-11-09", TODAY), "4h left · today 1h, Fri 1h30, Sat 1h30 · finishes Mon, on the due day");
});

test("horizonLine: an overdue task finishes late, not on the due day", () => {
  assert.equal(horizonLine(st({ remaining_min: 30, state: "tight", finish_day: TODAY }), [alloc(TODAY, 30)], "2026-11-04", TODAY),
    "30m left · today 30m · finishes today, 1 day late");
});

test("horizonLine: past four days it says how many more, and a far day reads as a date", () => {
  const a = ["2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09", "2026-11-16"].map((d) => alloc(d, 60));
  assert.equal(horizonLine(st({ remaining_min: 360, finish_day: "2026-11-16" }), a, "2026-11-17", TODAY),
    "6h left · today 1h, Fri 1h, Sat 1h, Sun 1h, +2 days · finishes Nov 16, 1 day early");
});

test("horizonLine: won't fit says the hours short and the fixes; nothing left says so", () => {
  const a = [alloc("2026-11-05", 90), alloc("2026-11-06", 150, 60)];
  assert.equal(horizonLine(st({ state: "wont_fit", remaining_min: 240, short_min: 60, finish_day: "2026-11-06" }), a, "2026-11-06", TODAY),
    "4h left · today 1h30, Fri 2h30 · 1h short: move the due date, cut the estimate or raise a day's cap");
  assert.equal(horizonLine(st({ remaining_min: 0, finish_day: null }), [], "2026-11-06", TODAY), "Nothing left to plan");
});

test("horizonChip: On track, Tight, or Won't fit with the hours short", () => {
  assert.deepEqual(horizonChip(st()), { text: "On track", level: "ok" });
  assert.deepEqual(horizonChip(st({ state: "tight" })), { text: "Tight", level: "risk" });
  assert.deepEqual(horizonChip(st({ state: "wont_fit", short_min: 90 })), { text: "Won't fit · 1h30 short", level: "overdue" });
});

test("duePill: says Due, the day and how far off, coloured by how soon", () => {
  assert.deepEqual(duePill("2026-11-03", TODAY), { text: "Overdue · 2 days", level: "overdue", title: "Was due Tue Nov 3" });
  assert.equal(duePill(TODAY, TODAY).text, "Due today");
  assert.equal(duePill(TODAY, TODAY).level, "today");
  assert.deepEqual([duePill("2026-11-06", TODAY).text, duePill("2026-11-06", TODAY).level], ["Due tomorrow", "soon"]);
  assert.deepEqual([duePill("2026-11-07", TODAY).text, duePill("2026-11-07", TODAY).level], ["Due Sat · in 2 days", "soon"]);
  assert.deepEqual([duePill("2026-11-11", TODAY).text, duePill("2026-11-11", TODAY).level], ["Due Wed · in 6 days", "week"]);
  assert.deepEqual([duePill("2026-11-14", TODAY).text, duePill("2026-11-14", TODAY).level], ["Due Nov 14 · in 9 days", "later"]);
  assert.equal(duePill("2026-12-03", TODAY).text, "Due Dec 3 · in 4 weeks");
});

test("duePill: at risk with no horizon state shows as soon, and says why", () => {
  const p = duePill("2026-11-14", TODAY, true);
  assert.equal(p.level, "soon");
  assert.match(p.title, /At risk/);
});
