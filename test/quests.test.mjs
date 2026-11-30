// Daily quests (src/sheet/quests.mjs, docs/sheet-trident.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { openAreas, questArea, questTally } from "../src/sheet/quests.mjs";

const DAY = "2026-11-30";
const quests = [{ day: DAY, area: "work", task_id: "a" }, { day: DAY, area: "people", task_id: "b" }, { day: "2026-11-29", area: "health", task_id: "c" }];

test("questArea: a task's quest on its own day", () => {
  assert.equal(questArea(quests, { id: "a", day: DAY }), "work");
  assert.equal(questArea(quests, { id: "c", day: DAY }), null, "a rolled task's old quest stays on its day");
  assert.equal(questArea(quests, { id: "z", day: DAY }), null);
});

test("openAreas: the areas still free, in order, ignoring a gone task", () => {
  assert.deepEqual(openAreas(quests, DAY, new Set(["a", "b"])), ["health"]);
  assert.deepEqual(openAreas(quests, DAY, new Set(["b"])), ["work", "health"]);
});

test("questTally: done of set, null with none", () => {
  const tasks = new Map([["a", { done: true }], ["b", { done: false }]]);
  assert.equal(questTally(quests, DAY, tasks), "1 of 2 quests done");
  assert.equal(questTally(quests, "2026-12-01", tasks), null);
});
