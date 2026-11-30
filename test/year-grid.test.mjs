// Year at a glance (src/sheet/year-grid.mjs, docs/sheet-trident.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readMark, yearGrid, yearSpan } from "../src/sheet/year-grid.mjs";

const TODAY = "2026-11-30";

test("yearSpan: from this month's first day to the last day 12 months on", () => {
  assert.deepEqual(yearSpan(TODAY), { from: "2026-11-01", to: "2027-10-31" });
});

test("yearGrid: twelve months from this one, each with its own days", () => {
  const { months } = yearGrid(TODAY);
  assert.deepEqual(months.map((m) => m.label).slice(0, 4), ["Nov", "Dec", "Jan", "Feb"]);
  assert.equal(months[3].days.length, 28);
  assert.equal(months[2].year, 2027);
  const nov = months[0].days;
  assert.ok(nov[29].today && !nov[29].past && nov[28].past);
  assert.ok(nov[27].weekend, "Nov 28, 2026 is a Saturday");
});

test("yearGrid: marks cover their days; dues (undone) and academic entries are the day's items", () => {
  const { months } = yearGrid(TODAY, {
    marks: [{ from_day: "2026-12-20", to_day: "2027-01-05", label: "Home" }],
    dues: [{ due: "2026-12-04", title: "HW4", done: false, public: true }, { due: "2026-12-04", title: "x", done: true },
      { due: "2026-12-04", title: "Therapy form", done: false, public: false }],
    academic: [{ day: "2026-12-04", entries: [{ title: "Last day of classes" }] }],
  });
  assert.deepEqual(months[1].days[3].items, ["Due: HW4", "Due: private task", "Last day of classes"]);
  assert.deepEqual(months[1].days[19].marks, ["Home"]);
  assert.deepEqual(months[2].days[4].marks, ["Home"]);
  assert.deepEqual(months[2].days[5].marks, []);
});

test("readMark: a one-day mark, and the errors", () => {
  assert.deepEqual(readMark({ from_day: "2026-12-20", to_day: "", label: " Flight " }), { mark: { from_day: "2026-12-20", to_day: "2026-12-20", label: "Flight" } });
  assert.match(readMark({ from_day: "2026-12-20", to_day: "2026-12-01", label: "x" }).error, /after/);
  assert.match(readMark({ from_day: "", label: "x" }).error, /dates/);
});
