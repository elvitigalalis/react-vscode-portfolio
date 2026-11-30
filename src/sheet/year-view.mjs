// Year at a glance on /plan (docs/sheet-trident.md): a dialog with the next 12 months side by
// side (year-grid.mjs), his year marks (trips, holidays), due dates and the academic calendar,
// and a form to add a mark. planner.mjs imports it on the first open. Text goes in through
// textContent only.
import * as api from "./api.mjs";
import { el, failed, state } from "./planner.mjs";
import { readMark, yearGrid, yearSpan } from "./year-grid.mjs";
import { dayLabel } from "./logic.mjs";

let dialog = null;
let wired = false;

async function draw() {
  const { from, to } = yearSpan(state.today);
  const [marks, dues, academic] = await Promise.all([
    api.listYearMarks(from, to).catch(() => []),
    api.listDueTasks(from, to),
    api.listAcademic(from, to).catch(() => []),
  ]);
  const { months } = yearGrid(state.today, { marks, dues, academic });
  const grid = el("div", { className: "sheet-year-grid", role: "group", ariaLabel: "The next 12 months" },
    ...months.map((m) => el("section", { className: "sheet-year-month", ariaLabel: `${m.label} ${m.year}` },
      el("h3", { className: "sheet-year-mh", textContent: m.label }),
      el("ol", { className: "sheet-year-days" }, ...m.days.map((d) => {
        const words = [...d.marks, ...d.items];
        const li = el("li", {
          className: `sheet-year-day${d.weekend ? " is-weekend" : ""}${d.today ? " is-today" : ""}${d.past ? " is-past" : ""}${d.marks.length ? " is-marked" : ""}${d.items.length ? " has-items" : ""}`,
          title: `${dayLabel(d.day).weekday} ${dayLabel(d.day).date}${words.length ? `: ${words.join("; ")}` : ""}`,
        }, el("span", { className: "sheet-year-n", textContent: String(d.n) }), words.length ? el("span", { className: "sheet-year-what", textContent: words[0] }) : null);
        return li;
      })))));
  dialog.querySelector("[data-year-grid]").replaceChildren(grid);
  dialog.querySelector("[data-year-marks]").replaceChildren(...marks.map((k) => {
    const remove = el("button", { type: "button", className: "sheet-btn ghost", textContent: "Remove", ariaLabel: `Remove ${k.label}` });
    remove.onclick = () => api.deleteYearMark(k.id).then(draw, failed);
    const when = k.from_day === k.to_day ? dayLabel(k.from_day).date : `${dayLabel(k.from_day).date} – ${dayLabel(k.to_day).date}`;
    return el("li", {}, el("span", { textContent: `${k.label} · ${when}` }), " ", remove);
  }));
}

async function add(e) {
  e.preventDefault();
  const form = e.target;
  const { mark, error } = readMark(Object.fromEntries(new FormData(form)));
  dialog.querySelector("[data-year-note]").textContent = error ?? "";
  if (error) return;
  try {
    await api.insertYearMark(mark);
    form.reset();
    await draw();
  } catch (err) { failed(err); }
}

export async function openYear(root) {
  dialog = root.querySelector("[data-year]");
  if (!wired) { dialog.querySelector("[data-year-form]").addEventListener("submit", add); wired = true; }
  dialog.showModal();
  await draw().catch(failed);
}
