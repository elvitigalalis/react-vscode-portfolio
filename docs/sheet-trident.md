# Trident on The Sheet

Ali Abdaal's Trident system plans at three levels: a year at a glance, an ideal week of
containers, and the day, with three daily quests. The Sheet already had the day (the morning plan,
blocks) and the horizon (minutes per day up to each due date, [sheet-horizon.md](sheet-horizon.md)).
This adds the other pieces. Terms are in [GLOSSARY.md](../GLOSSARY.md); the calendar decision is
[ADR 0009](adr/0009-container-events-block-the-week-ahead.md).

## Ideal week (containers)

- Settings → Ideal week lists the containers: a name, weekdays, a start and an end (at least 30
  minutes) and a kind, deep or light. Table `containers`.
- read_planner gives the morning plan D's containers (`containers`: name, from, to, kind). The
  prompt ([sheet-morning-task.md](sheet-morning-task.md)) puts hard work in deep ones and light or
  mail and admin tasks in light ones, after busy times, approved blocks and firm habits.
- busy-sync (every 10 minutes) mirrors the next seven days' containers to the "Time blocks"
  calendar as container events (table `container_events`, one row per container and day). Each
  title lists the tasks horizon planning has for it ("Deep work · HW4, 1 private"); a private task
  is only counted. The events have no reminders. Today's go once today has an approved task
  block; removing a container deletes its future events; past days' rows are forgotten and their
  events kept.

## Daily quests

- Today's column on /plan has a box per open area (work, health, people). Typing a task there
  adds it to today and makes it that area's quest (table `quests`, one per day and area). A quest
  task shows a star badge.
- read_planner marks quest tasks (`quest`: area) and lists them first. The morning plan gives
  each a block, or says in couldnt_fit why it can't.

## Year at a glance

- The ⋯ menu's Year opens a dialog: the next twelve months side by side, days down. Each day shows
  tasks due, the academic calendar and year marks.
- Year marks (table `year_marks`) are labelled stretches of days, such as a trip, added and
  removed in the dialog.

## Weekly look-ahead

The weekend review stays the morning brief's and the horizon's job: the year view and the
container events show the week ahead, so no separate ritual is added.
