// Settings, Ideal week (docs/sheet-trident.md): the containers Claude fills with tasks of their
// kind and busy-sync blocks on the calendar for the week ahead, each with Remove, and a form to
// add one. Text goes in through textContent only.
import * as api from "./api.mjs";
import { actHooks, el, failed, settingsHooks } from "./planner.mjs";
import { containerLine, readContainer } from "./containers.mjs";

let root;
const $ = (sel) => root.querySelector(sel);

async function draw() {
  const list = await api.listContainers();
  $("[data-containers]").replaceChildren(...(list.length ? list.map((c) => {
    const remove = el("button", { type: "button", className: "sheet-btn ghost", textContent: "Remove", ariaLabel: `Remove ${c.name}` });
    remove.dataset.act = "container-remove";
    remove.dataset.id = c.id;
    return el("li", {}, el("span", { textContent: containerLine(c) }), " ", remove);
  }) : [el("li", { className: "small", textContent: "No containers yet." })]));
}

async function add(e) {
  e.preventDefault();
  const form = $("[data-container-form]");
  const f = new FormData(form);
  const { container, error } = readContainer({ ...Object.fromEntries(f), days: f.getAll("days[]") });
  $("[data-container-note]").textContent = error ?? "";
  if (error) return;
  try {
    await api.insertContainer({ ...container, position: Date.now() / 1000 });
    form.reset();
    await draw();
  } catch (err) { failed(err); }
}

async function remove(e) {
  try {
    await api.deleteContainer(e.target.dataset.id);
    await draw();
    $("[data-container-form] input").focus();
  } catch (err) { failed(err); }
}

export function setupContainerSettings(node) {
  root = node;
  settingsHooks.push(() => draw().catch(failed));
  $("[data-container-form]").addEventListener("submit", add);
  actHooks["container-remove"] = remove;
}
