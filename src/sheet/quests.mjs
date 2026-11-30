// Daily quests (docs/sheet-trident.md): three a day, one each for work, health and people, the
// Trident's "daily number ones". Each is a task on its day with a quests row; the morning plan
// gives every one a block. Pure, so node --test covers it.
export const AREAS = ["work", "health", "people"];
export const AREA_NAMES = { work: "Work", health: "Health", people: "People" };

// The area of a task's quest, or null: `quests` are { day, area, task_id } rows.
export const questArea = (quests, task) => quests.find((q) => q.task_id === task.id && (!task.day || q.day === task.day))?.area ?? null;

// The areas still without a quest on `day`, in order, given the tasks that exist (a deleted
// task's row is gone with it, but a page's state may still hold one for a moment).
export const openAreas = (quests, day, taskIds) =>
  AREAS.filter((a) => !quests.some((q) => q.day === day && q.area === a && taskIds.has(q.task_id)));

// "2 of 3 quests done", or null with none set.
export function questTally(quests, day, tasks) {
  const set = quests.filter((q) => q.day === day && tasks.has(q.task_id));
  if (!set.length) return null;
  const done = set.filter((q) => tasks.get(q.task_id).done).length;
  return `${done} of ${set.length} quest${set.length === 1 ? "" : "s"} done`;
}
