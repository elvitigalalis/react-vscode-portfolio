# Container events block the week ahead; tasks stay minutes

[ADR 0006](0006-horizon-planning-in-code.md) keeps future days as minutes only, rejecting timed
tentative blocks because they flood the calendar and every change moves many of them. Ali
Abdaal's Trident system asks for the opposite view: the whole week blocked out on the calendar, so
the time is visibly spoken for before it fills up. Lisul asked for the week to be blocked out.

## Decision

**Future days get one Google event per container, at the container's fixed times; only its title
changes.**

- Lisul sets containers (the ideal week) in Settings. busy-sync puts each one on the "Time blocks"
  calendar for the seven days after today and titles it with the tasks horizon planning has for
  that day, light tasks in light containers first, the rest in deep ones
  (`src/sheet/containers.mjs`).
- A re-flow changes titles only. Times never move, so a change touches at most one event per
  container per day and adds none.
- Today's container events go once today has an approved task block: the morning plan's real
  blocks replace them. Past days' events stay as a record.
- Allocation stays as ADR 0006 has it: minutes per day, placed by code. Containers only guide
  where Claude times today's minutes.
- Container events are never busy time: busy-sync reads busy times from the other calendars.

## Why

- **The week looks blocked without churn.** Fixed times keep the calendar stable, which was the
  reason 0006 rejected per-task tentative blocks.
- **The plan stays in code.** Titles come straight from `horizon_alloc`, so the calendar always
  matches the planner and nothing new needs judging.

## Considered Options

- **Per-task tentative blocks on future days.** Still rejected, for ADR 0006's reasons.
- **Containers on /plan only, never on Google.** Cheaper, but the point of blocking the week is
  seeing it on the calendar Lisul already looks at. Rejected.
