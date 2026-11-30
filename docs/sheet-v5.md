# Spec: A plan that keeps up all day

The Sheet's fifth version: one rough plan for the day, kept current, with Lisul still approving
every change. Busy times sync on the server, approved blocks are locked, each plan is a numbered
revision, plain code decides when a replan is worth a run, Finished? checks teach The Sheet his
pace, the day keeps breaks, travel time and a workload cap, and new read-only sources (GitHub,
Jira, Slack, Handshake, the academic calendar, weather) reach the planner. The product spec is
issue 47 and the tickets are issues 48–63. Terms are as in [GLOSSARY.md](../GLOSSARY.md). This
builds on [sheet-morning.md](sheet-morning.md) and [sheet-glance.md](sheet-glance.md). The
server-side decisions are in ADR 0004.

## Contracts

The tickets are built in parallel, so they share the exact names below. A ticket may add to a
contract, but must not change it without updating this section in the same commit. Lines marked
**Decided** settle a detail spec 47 left open.

### Rules shared by every ticket

- **v4 stays green.** Every v5 rule in `checkProposal` applies only to a snapshot with
  `version: 5`, which v5's `planSnapshot` always sets. A snapshot without it (the hand-built
  fixtures in test/v4-*.verify.test.mjs) is checked, and its rows shaped, exactly as in v4. In
  nudges.mjs the v5 plan buttons, plan taps and brief lines key off the fields that carry them
  (`proposal.rev`, `snapshot.weather`, …); a snapshot without them reads as v4. **Decided:** this
  keeps the v4 verification tests passing unchanged.
- **Local times** are "HH:MM", 24-hour, in `settings.time_zone`, on the day named. Stored times
  are `timestamptz` and travel as ISO strings; computed ones are `toISOString()` UTC.
- **Free text from outside** (mail, feeds, GitHub, Jira, Slack, NWS) reaches Telegram only after
  `linkish` (proposal.mjs) says no, or as a fixed word. Titles from sources are cut with
  `cutTitle` and kept to one line.
- **Pace kinds** are `course` (source `brightspace`), `campus` (tag `campus`), `github`
  (source `github`), `jira` (source `jira`) and `other` (everything else, including `mail`).

### Schema (`supabase/schema.sql`: appended in one "v5" section per ticket, safe to re-run)

Every new table has RLS on, the `owner_all` policy under `is_owner()`, `revoke all … from anon`,
and appears in no public view. Tables only a server function writes also
`revoke insert, update, delete … from authenticated`.

```
proposals  + rev int not null default 1 check (rev between 1 and 999)
             primary key (day, rev)                      -- was (day): drop proposals_pkey, add it back
           + run_trigger text not null default 'morning' check (run_trigger in ('morning','replan'))
           + reasons text[] not null default '{}'        -- REASON_WORDS names only (replan.mjs)
           + couldnt_fit uuid[] not null default '{}'    -- task ids
           + suggested jsonb not null default '[]'       -- [{ account, message_id, title, due, kind }]
           + blocks jsonb not null default '[]'          -- the revision's proposed blocks, as written:
                                                         --   [{ task_id | habit_id, starts_at, ends_at }]
             status check adds 'superseded'
days       + turned_down uuid[] not null default '{}'    -- task ids turned down on this day
blocks     + habit_id uuid references habits on delete cascade
             task_id drops not null; check ((task_id is null) <> (habit_id is null))
busy       + source text not null default 'calendar' check (source in ('calendar','handshake','message'))  -- message: sheet-messages.md
             primary key (source, starts_at, ends_at)    -- was (starts_at, ends_at)
tasks      + link text check (link is null or link ~ '^https://')   -- GitHub/Jira page; never public
needs_you  + source text not null default 'mail' check (source in ('mail','slack','jira'))
           kind adds 'assigned'                         -- a Jira issue newly assigned to him
                                                         --   ('slack' only for old rows: Slack no longer feeds it)
           + not_needed boolean not null default false   -- done = true as well
           + sender_hash text                            -- the From address's salted hash, set by
                                                         --   the server (fix: was from_address)
nudges     kind adds 'finished', 'replan'
mail_accounts + history_id text                          -- the mail sync's Gmail history position
settings   + replans_on boolean not null default false
           + workload_cap_min int not null default 360 check (workload_cap_min between 60 and 960)
           + enrollment_at timestamptz                   -- spring enrollment opens
           + weather_point text not null default '40.9126,-73.1234'
               check (weather_point ~ '^-?\d{1,2}\.\d{1,4},-?\d{1,3}\.\d{1,4}$')
           + github_orgs text[] not null default '{}'
           + plan_edited_at timestamptz                  -- /plan's last write (see replans)

calendar_account   id boolean pk default true check (id), email text not null,
                   vault_secret_id uuid, connected_at timestamptz not null default now(),
                   last_error text                       -- browser: select, delete only
changes    id uuid pk default gen_random_uuid(), at timestamptz not null default now(),
           kind text not null check (kind in ('mail','busy','course','campus','github','jira','slack','handshake')),
           reason text not null,                         -- one of REASON_WORDS (replan.mjs)
           weight int not null check (weight between 1 and 10),
           ref text check (char_length(ref) <= 200),     -- an id in the source; never a title
           replan_id uuid references replans on delete set null,   -- the replan it started (create replans first)
           consumed_day date, consumed_rev int           -- the revision that read it
replans    id uuid pk default gen_random_uuid(), at timestamptz not null default now(),
           day date not null, reasons text[] not null, counts jsonb not null,   -- { kind: n }
           result text check (result in ('started','failed','rate_limited')),  -- null while sending
           retry_after timestamptz, session_id text, error text check (char_length(error) <= 300)
actuals    id uuid pk default gen_random_uuid(), at timestamptz not null default now(),
           day date not null, task_id uuid not null, block_id uuid,  -- no foreign keys: outlives both
           kind text not null check (kind in ('course','campus','github','jira','other')),
           est_min int, minutes int not null check (minutes between 1 and 960)
habits     id uuid pk default gen_random_uuid(), name text not null check (char_length(name) between 1 and 40),
           days int[] not null check (days <@ '{1,2,3,4,5,6,7}' and cardinality(days) > 0),  -- ISO, 1 = Monday
           ideal time not null, minutes int not null check (minutes between 15 and 240 and minutes % 5 = 0),
           flex_min int not null default 30 check (flex_min between 0 and 240),
           defence text not null default 'flexible' check (defence in ('flexible','firm')),
           position double precision not null default 0, created_at timestamptz not null default now()
feedback   id uuid pk default gen_random_uuid(), at timestamptz not null default now(),
           item text not null check (item in ('proposal','block','needs_you','finished')),
           action text not null check (action in ('approve','skip','turn_down','done','not_needed',
                                                  'undo','finished','more','nostart','tomorrow')),
           ref jsonb not null                            -- ids only (below); append-only:
                                                         -- revoke update, delete from authenticated
triage_rules id uuid pk default gen_random_uuid(),
           match text not null check (match in ('address','domain','sender')),   -- fix: sender
           pattern text not null check (pattern = lower(pattern) and char_length(pattern) between 3 and 254),
           action text not null check (action in ('always','never')),
           created_at timestamptz not null default now(), unique (match, pattern),
           label text check (char_length(label) <= 80)  -- fix: a sender rule's display name;
                                                         --   its pattern is a sender hash
known_senders hash text pk check (hash ~ '^[0-9a-f]{64}$'), last_sent_at timestamptz not null
message_senders account text, message_id text, thread_id text not null,
           address_hash text not null, domain_hashes text[] not null default '{}',   -- fix: hashes
           at timestamptz not null, primary key (account, message_id)                --   only
reply_state account text, thread_id text, primary key (account, thread_id),
           state text not null check (state in ('owed','awaiting')),
           since timestamptz not null,                   -- the newest message's date
           message_id text not null,                     -- the newest message
           who text not null check (char_length(who) <= 80),   -- display name only, never an address
           updated_at timestamptz not null default now()
academic_days day date pk, entries jsonb not null default '[]',   -- academicEntries for the day (SRC3)
           fetched_at timestamptz not null default now()
weather_cache id boolean pk default true check (id), point text not null,
           forecast_url text,                            -- the point's forecastHourly, cached
           periods jsonb not null default '[]',          -- weatherPeriods output
           alerts jsonb not null default '[]',           -- weatherAlerts output
           fetched_at timestamptz
```

- **Feedback `ref`s:** proposal `{ day, rev }`; block `{ day, task_id }`; needs_you
  `{ account, message_id, sender_hash }`; finished `{ block_id, task_id }`.
- **Sender hashes (fix).** No From address is kept in plain text, as spec 47 says of
  known_senders. mail.mjs's `senderHashes(address, salt)` gives `{ address_hash, domain_hashes }`:
  `senderHash` (below) of the address, and of its domain and each parent, longest first
  (`mail.acme.com`, `acme.com`, `com`). mail-sync writes them to `message_senders`; Needs you rows
  and their feedback carry `sender_hash` (the address hash). The schema deletes `message_senders`
  rows without hashes, drops `message_senders.from_address` and `needs_you.from_address`, and
  strips `from_address` from feedback refs; every check is safe to re-run. `reply_state.who`
  stays a display name, which spec 47 allows ("sender names only").
- **Writers.** Server functions (service key) write `calendar_account`, `changes`, `replans`,
  `known_senders`, `message_senders`, `reply_state`, `weather_cache` and `academic_days`; the browser may read
  them, and delete `calendar_account`. `apply_proposal` runs as the owner (`security invoker`),
  so `changes` keeps `grant update (consumed_day, consumed_rev) … to authenticated` for it to
  mark the changes a revision read. /plan writes `habits` and `triage_rules`. Telegram and
  /plan insert `feedback`; nobody updates or deletes it but `nightly_roll`. Telegram inserts
  `actuals`.
- **Vault, the calendar grant** (as `mail_account_save` and `mail_refresh_token`, revoked from
  `public, anon, authenticated`):
  - `calendar_account_save(account text, refresh text) returns void` stores the token as
    `calendar_refresh:<account>`, reusing the secret on reconnect;
  - `calendar_refresh_token() returns text` returns it, or null;
  - deleting the row deletes its Vault secret (trigger `calendar_account_forget`).
  - `busy_sync_save(from_at timestamptz, to_at timestamptz, rows jsonb, change jsonb default null)
    returns void` (S1, service key only) is busy-sync's one call: it replaces the `calendar` busy
    rows overlapping `from_at` to `to_at`, sets `busy_as_of = from_at`, and inserts `change` into
    `changes` when given and the table exists.
  - `handshake_sync_save(from_at timestamptz, to_at timestamptz, rows jsonb) returns void`
    (SRC3, service key only) is ical-sync's Handshake write: it replaces the `handshake` busy rows
    overlapping `from_at` to `to_at`, and when that set changed inserts `{ kind: 'handshake',
    reason: 'handshake_change', weight: 3, ref: null }` into `changes` when the table exists.
- **Revisions.** Each function is `security invoker`, takes a row lock on `d`'s proposals
  rows, and raises with the exact text shown:
  - `apply_proposal(d date, replaces int, blocks jsonb, habit_blocks jsonb default '[]',
    needs jsonb default '[]', picks jsonb default '[]', note text default null,
    couldnt_fit uuid[] default '{}', suggested jsonb default '[]',
    run_trigger text default 'morning', reasons text[] default '{}') returns int` writes
    revision `coalesce(replaces, 0) + 1` and returns it.
    - It refuses `'the newest revision for % is %, not %'` (d, newest or 0, replaces or 0) unless
      `replaces` is d's newest revision (null when d has none).
    - It refuses `'the plan for % is already %'` when the newest is `skipped` or `lapsed`, or
      `days.shutdown` is true for d (then: `lapsed`).
    - It marks a `pending` newest revision `superseded`. An `approved` one stays approved.
    - It deletes d's proposed blocks and inserts `blocks` (`[{ task_id, starts_at, ends_at }]`)
      and `habit_blocks` (`[{ habit_id, starts_at, ends_at }]`) with `proposed = true`. It never
      touches a block with `proposed = false`.
    - It inserts the revision `pending` with `created_at = clock_timestamp()`, its `blocks` (both
      lists, in start order), `couldnt_fit`, `suggested`, `run_trigger` and `reasons`.
    - Needs you is as in v4: open items for d are replaced, `(account, message_id)` already there
      is skipped.
      **Decided (SRC2):** only `source = 'mail'` items are replaced; Jira items (and old Slack
      ones) stay until done.
    - It sets `consumed_day = d, consumed_rev = <new rev>` on every `changes` row with both null
      and `at <= read_at`. **Fix:** `apply_proposal` takes a last argument `read_at timestamptz
      default null`, read_planner's `read_at` passed back by submit_proposal; null (an older
      prompt) means `now()`, as before, and a time after now reads as now. The revision keeps it
      in `proposals.read_at`, so a change logged while the run worked waits for the next replan.
    - The v4 `apply_proposal(date, jsonb, jsonb, jsonb, text)` is dropped, and V1 moves the v4
      apply_proposal checks in tools/test-schema.sh to this signature.
  - `approve_proposal(d date, rev int) returns int` refuses `'revision % of % is not the pending
    one'` unless `rev` is d's newest revision and it is `pending`. It then clears `proposed` on
    d's proposed blocks, sets the revision `approved`, and (A1) creates its suggested tasks. It
    returns the number of blocks approved.
  - `skip_proposal(d date, rev int) returns void` refuses the same way, then deletes d's proposed
    blocks and sets the revision `skipped`.
  - **Suggested tasks (A1)**, created by `approve_proposal`: one task per suggestion in the
    "Inbox" list, with `title`, `due`, `public = false`, `source = 'mail'` and
    `source_uid = account || ':' || message_id`. `feed_seen ('mail', source_uid)` is recorded, and
    a uid already in it is skipped, so a message makes one task, ever, even after he deletes it.
  - `lapse_proposals_on` and `nightly_roll` lapse every `pending` revision, not one row per day.
  - `turn_down(d date, task uuid) returns void` (owner, `security invoker`) deletes d's proposed
    blocks of `task` and appends it to `days.turned_down`, inserting the days row if needed.
    /plan's × on a proposed block calls it.
- **`nightly_roll()`** also deletes `changes`, `replans`, `reply_state` and `message_senders` rows
  older than 14 days, and `actuals` and `feedback` older than 120 days.
- **Cron jobs** (each as `sheet-brightspace`: an Edge Function URL and `sheet_cron_secret` from
  Vault, doing nothing until both exist):

  | Job | Schedule | Function | Vault URL name |
  |---|---|---|---|
  | `sheet-busy` | `*/10 * * * *` | `busy-sync` | `sheet_busy_url` |
  | `sheet-mail` | `2-59/5 * * * *` | `mail-sync` | `sheet_mail_url` |
  | `sheet-work` | `40 * * * *` | `work-sync` (GitHub, Jira) | `sheet_work_url` |
  | `sheet-slack` | `42 * * * *` | `slack-sync` | `sheet_slack_url` |
  | `sheet-ical` | `25 * * * *` | `ical-sync` (Handshake, academic) | `sheet_ical_url` |
  | `sheet-weather` | `50 * * * *` | `weather` | `sheet_weather_url` |

  The replan decision runs inside `sheet-telegram`'s minute tick. **Decided:** one function per
  ticket, so parallel tickets don't edit one file.
- **Decided:** the Handshake and academic calendar links are function secrets
  (`SHEET_HANDSHAKE_ICS`, `SHEET_ACADEMIC_ICS`), as `SHEET_BRIGHTSPACE_ICS` is, so no settings
  column holds them and the client never sees them.

### Pure modules (`src/sheet/`, no network, `node --test` covers them)

#### `freebusy.mjs`, new (S1)

- `freeBusyRequest(settings, now)` returns the body for `freebusy.query`
  (https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query):
  `{ timeMin, timeMax, items: [{ id }] }`.
  - `timeMin` is `now`, `timeMax` is `now` + 7 days, both `toISOString()`.
  - `items` is `settings.owner_email` (his main calendar's id), then `settings.calendars`, in
    order, once each, leaving out `settings.gcal_calendar_id` ("Time blocks").
- `freeBusyRows(response, now, blocksCalendar)` returns `{ rows, failed }`.
  - `rows` are `[{ starts_at, ends_at }]` from every calendar's `busy` list except
    `blocksCalendar`. They are `toISOString()` UTC, as Google gives them, dropped when they
    don't overlap `now` to `now` + 7 days, once per pair, sorted by start then end. Google cuts
    each span to the query's range, so a row can start at `now` or end at `now` + 7 days. Spans
    are not merged, as `busyRows` doesn't merge them.
  - `failed` lists the calendar ids whose entry has `errors`, in response order. A failed
    calendar adds no rows.
  - **Decided:** all-day events count as busy here, since free/busy can't tell them apart. Events
    marked free never appear in free/busy.
- `busyChange(before, after, blocks, now, timeZone, shutdown)` returns one `changes` row
  `{ kind: 'busy', reason, weight, ref: null }`, or null when nothing changed that could change
  the rest of today's plan. `shutdown` is today's line, `"HH:MM"` (`shutdownFor`), or midnight
  without one.
  - **Fix:** it compares the time covered from `now` to `shutdown`, not the spans as sets. The
    spans differ at every sync without his calendar changing: Google cuts an event in progress to
    start at `now` and one crossing the 7-day edge to end there, and that edge takes in next
    week's events as it moves. A weekly class wrote `busy_change` every 10 minutes for as long as
    it lasted, and each one replanned (2026-11-05: 19:00-22:00 UTC, next Thursday's 19:00-20:20
    and 20:30-22:00).
  - `busy_overlap`, weight 10: a span in `after` has time on a block (approved or proposed) today
    that ends after `now`, from `now` on, that `before` didn't cover;
  - `time_freed`, weight 4: otherwise, when busy minutes from `now` to `shutdown` fell by 60 or
    more;
  - `busy_change`, weight 2: otherwise, when the time covered from `now` to `shutdown` differs. A
    change wholly outside that window makes no row; the next plan reads `busy` as it stands.

#### `replan.mjs`, new (R1)

- `REASON_WORDS`, the fixed reason names a `changes` row carries, and their words for Telegram.
  They are finer than the change kinds that routine-fire.mjs's `REASONS` lists (R0, landed):

  | reason | kind | weight | words |
  |---|---|---|---|
  | `busy_overlap` | busy | 10 | a busy time landed on a block |
  | `time_freed` | busy | 4 | time freed up |
  | `busy_change` | busy | 2 | busy times changed |
  | `course_due_soon` | course | 8 | a course task is due within 48 hours |
  | `course_change` | course | 3 | course tasks changed |
  | `campus_change` | campus | 3 | campus events changed |
  | `mail_owed` | mail | 8 | a known sender is waiting on a reply |
  | `mail_new` | mail | 2 | new mail |
  | `github_due_soon` / `github_change` | github | 8 / 3 | a GitHub item is due within 48 hours / GitHub items changed |
  | `jira_due_soon` / `jira_change` | jira | 8 / 3 | a Jira ticket is due within 48 hours / Jira tickets changed |
  | `slack_new` | slack | 3 | new Slack mentions |
  | `handshake_change` | handshake | 3 | Handshake events changed |

  A due date counts as "within 48 hours" when it is today, tomorrow or the day after.
- `shouldReplan(changes, state, now)` returns `{ fire: true, reasons, counts, ids }` or
  `{ fire: false, hold }`.
  - `changes` are the rows with `replan_id` and `consumed_rev` null. Rows with `at` after `now`,
    or at or before `state.seen_until`, are ignored (the plan already saw them, and the run's
    own proposal never counts). **Fix:** `seen_until` is the newest revision's `read_at`, or its
    `created_at` without one; a state without `seen_until` reads `last_plan_at` instead.
  - `state` is `{ settings: { time_zone, replans_on, morning_on }, day: today's days row | null,
    shutdown: "HH:MM", plans_today, last_plan_at, last_edit_at }`:
    - `plans_today`: 1 when today has a `morning` revision, plus today's `replans` rows that
      fired (result `started`, or null while sending); a `failed` or `rate_limited` row never
      ran and counts for nothing;
    - `last_plan_at`: the later of the newest revision's `created_at` and the newest such
      `replans.at`, today, or null;
    - `seen_until`: today's newest revision's `read_at ?? created_at`, or null;
    - `closed`: today's newest revision is `skipped` or `lapsed`;
    - `last_edit_at`: `settings.plan_edited_at`.
  - The holds, checked in this order, give `hold`:
    `replans_off`, `morning_off`, `quiet` (before 8:00 or from 23:00), `shut_down`
    (`day.shutdown`), `closed` (fix: `state.closed`, today's newest revision is `skipped` or
    `lapsed`, which apply_proposal would refuse anyway), `after_shutdown` (at or after the shutdown line), `daily_cap`
    (`plans_today` ≥ 8), `too_soon` (under 60 minutes since `last_plan_at`), `editing` (under 10
    minutes since `last_edit_at`).
  - Then the rules, over the changes left. A fire is a full Claude run, so it needs a reason that
    can change today's plan:
    - fire when one has weight ≥ 8 (`busy_overlap`, `woke_late`, `course_due_soon`, `mail_owed`,
      `github_due_soon`, `jira_due_soon`);
    - or one that isn't quiet (`time_freed`, `busy_change`) is ≥ 15 minutes old, so a burst of
      calendar edits lands in one run;
    - or, for the quiet reasons (`mail_new`, `slack_new`, `campus_change`, `course_change`,
      `github_change`, `jira_change`, `handshake_change`): the last plan is ≥ 5 hours ago (with no
      plan today, the oldest change is) and the oldest change is ≥ 15 minutes old. Otherwise they
      wait and ride along on the next fire, whose `ids` take every change left.

    Why 5 hours: Needs you only gets new mail triaged by a run, and midday and late afternoon are
    fresh enough. From a morning plan near 6 am that is two catch-ups before a 5-11 pm shutdown,
    where 4 hours is three and 6 leaves mail untriaged until after lunch. Jira updates reach
    Needs you without a run (work-sync); Slack no longer feeds it, and `slack_new` is no longer
    written. `mail_owed` stays at once: a known sender is waiting,
    and the run drafts the reply.

    With no changes, `hold` is `nothing`; with changes and no rule met, `waiting`.
  - A message Lisul sends starts its own run (docs/sheet-messages.md) and never passes through
    here. A revision it makes is `run_trigger` `replan` with empty `reasons`, as no change started
    it, and marks the changes it read consumed.
  - On fire: `reasons` are the distinct reasons, highest weight first, then by name; `counts` is
    `{ kind: n }` for the kinds present; `ids` are the changes' ids.
- The fire text is routine-fire.mjs's `fireText("replan", counts)` (R0, landed), built from
  `counts` alone: `"trigger: replan\nreasons: mail 3, busy 1"`. The reason names stay on the
  server, in `replans.reasons` and the revision.
- `reasonWords(reasons)` returns their words joined with ", ", for the replan message.
- (R1 adds) `changeRow(reason, ref)` gives the `changes` row `{ kind, reason, weight, ref }` for a
  reason; `replanState({ settings, day, proposals, replans })` builds `state` from today's rows;
  `rateLimited(replans, now)` is true while a `retry_after` is ahead. feeds.mjs gains
  `courseChanges(out, tasks, today)` (one row per inserted or updated course task) and
  `campusChange(before, after, now, timeZone)`. **Decided:** a campus change counts only when
  the events left today differ, since the 14-day window changes almost every hour.

#### `pace.mjs`, new (P1)

- `paceKind(task)` returns the pace kind (see "Rules shared by every ticket").
- `PACE_SAMPLES = 5`, `PACE_WINDOW = 20`, `PACE_LIMITS = [0.5, 3]`.
- `paceByKind(actuals)` returns `{ course, campus, github, jira, other }`, each `{ pace, n }`:
  - per kind, the newest `PACE_WINDOW` rows (by `at`) with `est_min > 0`;
  - `n` is how many that is, and `pace` is the median of `minutes / est_min` over them (the mean
    of the middle two for an even count), clamped to `PACE_LIMITS` and rounded to 2 decimals;
  - `pace` is null when `n < PACE_SAMPLES`.
  - **Decided:** pace is computed here, not in SQL, so one function serves read_planner,
    Settings and the tests.
- `pacedMinutes(task, paces)` returns the minutes a block for `task` must have:
  `est = task.est_min ?? 30`, times the kind's pace when it isn't null, rounded to the nearest 15
  (half up), then held to 15–240. **Decided:** "est_min when pace has too few samples" is read
  as est_min rounded the same way, which is what the morning task already does.
- `plannedVsDone(blocks, tasks, day, timeZone)` returns `[{ day, planned_min, done_min }]` for
  the 14 days before `day`, oldest first, leaving out days with no approved block: `planned_min`
  sums approved blocks' minutes on that day, `done_min` those whose task is done.

#### `proposal.mjs`, extended

- **`planSnapshot(rows, now)`** takes v4's rows plus `actuals`, `habits`, `turnedDown` (plan_day's
  `days.turned_down`), `replan` (the newest `replans` row today, or null), `changes` (rows with
  `at` after the newest revision's `created_at`), `triage`, `replyState`, `weather` (the
  `weather_cache` row or null) and `academic` (plan_day's academic calendar entries); a row set
  that isn't given reads as none. It returns v4's fields plus (the v4 shape test pins only v4's):
  ```
  version: 5,
  run: { trigger: "morning" | "replan", reasons: [reason], changes: { kind: n } },
  window: { from: "HH:MM", to: "HH:MM" },
  day_rules: { workload_cap_min, travel_min: 10, break_after_min: 90, break_min: 10 },
  tasks[] + paced_min,                 -- pacedMinutes
  pace: paceByKind(actuals),
  planned_vs_done: plannedVsDone(...),
  turned_down: [task_id],              -- and those tasks leave `tasks`
  habits: [{ id, name, ideal: "HH:MM", minutes, flex_min, defence }],   -- plan_day's weekday;
                                       -- firm ones first, then flexible, each by ideal, then position
  triage_rules: [{ match, pattern, action }],
  reply_state: { owed: [{ account, thread_id, who, since }], awaiting: [ … ] },
  weather: weatherHours(...),          -- [] without a cache
  academic: [{ title, all_day }],
  proposal: { rev, status, created_at, run_trigger } | null   -- the newest revision
  ```
  - `run.trigger` is `replan` when `replan` exists with result `started`, its `at` is after the
    newest revision's `created_at`, and it is under 30 minutes old; its `reasons` are then the
    replan's. Otherwise `morning` with `reasons: []`.
  - **plan_day of a replan run** (fix): `rows.plan_day`, when given, is the day planned.
    planner-mcp sets it with `planDayOf(now, time_zone, replan, todayRevision)`: today when
    today's newest `replans` row is `started`, under 30 minutes old and after today's newest
    revision, so a replan from 3 pm to shutdown plans the rest of today. The same holds for a
    message run that may go on as a replan of today (docs/sheet-morning-task.md, step 2b): with
    replans on, `planDayOf`'s fifth argument is the newest fired `messages` row, and
    `messageRunOf` is true when it fired under 30 minutes ago and after today's newest revision;
    read_planner then carries `message_run: true`, and submit_proposal records that run's
    revision as a `replan` even though its messages are answered by then. Otherwise v4's 3 pm
    rule. `snapshotQueries`, `paceQueries` and `replanQueries` take that plan_day, and
    `todayReplanQueries(now, time_zone)` reads the two rows it is decided from. A `replan` row
    of another day never makes a replan run.
  - `window.from` is 07:00, or, when plan_day is today, the later of 07:00 and now rounded up
    to the next quarter hour (9:07 → 09:15, 9:15 → 09:15). `window.to` is `shutdown`
    (`shutdownFor`, "Every to-do gets a time" below).
  - **Decided:** locked blocks stay in `blocks` with `proposed: false` rather than being copied
    into `busy`, so the travel gap applies to busy times only, not between his own blocks.
- **`checkProposal(input, snapshot, senders = {})`**. With `version: 5`, `input` also takes
  `replaces` (int or null), `couldnt_fit` ([task_id]), `suggested` ([{ account, message_id,
  title, due, kind }]) and `habits` ([{ habit_id, start: "HH:MM" }]); absent lists are `[]`.
  `senders` maps `"<account> <message_id>"` to the message's sender hashes, `{ address,
  domains }` (planner-mcp reads them from `message_senders`), and a fourth argument
  `hashOf(pattern)` hashes a rule's pattern the same way (planner-mcp, with `SHEET_SENDER_SALT`;
  null without it). With `version: 5` it returns `{ ok, errors, rows, dropped }` (and, when ok,
  `next_day`: "Every to-do gets a time" below)
  (`rows` null and `dropped` `[]` when it fails), and v4's rules hold, plus:
  - **day and revision:** the proposal may be absent, `pending` or `approved` (a replan after
    approval). `skipped` and `lapsed` are refused as in v4 (field `day`). `replaces` must equal
    `snapshot.proposal?.rev ?? null`, or the error names `replaces`.
  - **blocks:**
    - A block for a task in `turned_down` is refused ("turned down today").
    - Each block lies inside `window`: it starts at or after `window.from` and ends by
      `window.to`. The error names the window's start or end.
    - `minutes` equals the task's `paced_min`.
    - No block (or habit block) overlaps a busy time widened by `travel_min` on each side. A block
      over the busy time itself keeps v4's error ("overlaps a busy time 2:00–3:20 pm"); one only
      inside the gap gets "needs 10 minutes of travel time around the busy time 2:00–3:20 pm".
      A block may end exactly 10 minutes before a busy time starts.
    - **The break rule:** take the day's approved blocks, the proposal's blocks and its habit
      blocks (not the pending revision's proposed blocks, which it replaces), sorted by start.
      Blocks less than `break_min` apart join one run. No run that holds a proposed block may
      span more than `break_after_min` from its first start to its last end. The error names the
      proposed block that carries the run past 90 minutes, or the latest proposed block in the
      run when that is an approved one. **Decided:** a single block longer than 90 minutes is
      allowed; the rule is about blocks in a row.
    - **The workload cap:** the minutes of the day's approved task blocks (past ones too) and
      the proposal's blocks add up to at most `workload_cap_min`. **Fix:** the cap is for work,
      so habit blocks, approved or proposed, stay out of it; they still count for free time,
      travel and breaks. The error
      names `blocks` and the cap ("blocks: 6h30 planned, over the 6h00 workload cap").
  - **habits:** each `habit_id` is in `snapshot.habits`, at most once; `start` is "HH:MM" and
    within `ideal ± flex_min` (inclusive); the block runs `minutes`, inside `window`, and obeys
    the overlap, travel and break rules (not the cap). Errors name `habits[i]`.
  - **couldnt_fit:** at most 12 ids, each in `snapshot.tasks`, none twice, none also placed in
    `blocks`. Errors name `couldnt_fit[i]`.
  - **suggested:** at most 5. `account` and `message_id` match an item in this submit's
    `needs_you`, at most one suggestion each; `title` is free text (v4's `text` rule) of at most 80
    characters; `due` is a date and required; `kind` is `assessment` or `interview`. Errors name
    `suggested[i]`.
  - **never-show rules:** a `needs_you` item whose sender (`senders`) a `never` rule in
    `snapshot.triage_rules` covers (`ruleCovers`: address, the pattern's hash equals the address
    hash; domain, it is one of the domain hashes, so `example.com` covers `mail.example.com`;
    sender, the pattern is the address hash) is dropped, not an error.
    `dropped` lists `[{ index, message_id, pattern }]`, and a suggestion for a dropped item is
    dropped with it. An `always` rule never drops anything.
  - **read_at** (fix): optional; `planSnapshot` returns `read_at` (its `now`), and a submitted
    `read_at` must be a time no later than the fresh snapshot's, or the error names `read_at`.
    When given, `rows.read_at` carries it (ISO, UTC); without it `rows` has no `read_at`.
  - **rows**, when ok, are `apply_proposal`'s named arguments: `{ d, replaces, blocks,
    habit_blocks, needs, picks, note, couldnt_fit, suggested, run_trigger, reasons }`, where
    `run_trigger` and `reasons` are `snapshot.run`'s, `needs` carries `sender_hash` from
    `senders` (null when unknown), and `habit_blocks` are `[{ habit_id, starts_at, ends_at }]`.
- **`proposalLines`** adds, after "Didn't fit": `"Couldn't fit: HW3, Lab 4."` (titles from
  `tasks`, cut to 30 characters, at most 3, then `" +2 more"` before the period), and one line
  per suggestion: `"Task to add: HackerRank assessment (due Nov 7)"`, the date as
  `dayLabel(due).date`.

#### `nudges.mjs`, extended

- **The snapshot** gains `busy` (today's busy rows), `weather` (the `weather_cache` row),
  `academic` (today's entries), `awaiting` (the `reply_state` rows with state `awaiting`) and
  `replanSent` (how many `replan` nudges went out today). `proposal` is today's newest revision,
  with `rev` and its `blocks`; for a plan tap, the tapped day's newest. `previous` (R1) is the
  revision before it that day, with `status` and `blocks`, or null.
- **Plan buttons** carry the revision when the proposal has one: `pa:<day>:<rev>` and
  `ps:<day>:<rev>`.
- **Taps.** `readTap` reads `pa:<day>:<rev>` and `ps:<day>:<rev>`, with a revision 1–999 without
  leading zeros, as `{ action: "pa" | "ps", day, rev, query_id, chat_id, message_id }`; anything
  else after the day is ignored (null). A v4 `pa:<day>` still reads as in v4, with no `rev`.
  **Decided:** `handleTap` treats a tap with no `rev` as rev 1 when the proposal has a `rev`, and
  as v4 did when it hasn't.
  - `handleTap` on a plan tap answers, in this order: "That plan has lapsed" (no proposal for that
    day, or the newest is `lapsed`); "A newer plan is out" (`tap.rev` below the newest `rev`);
    "Already approved" or "Already skipped"; otherwise it acts.
  - Approve all returns `{ changes: [{ rpc: "approve_proposal", args: { d, rev } }], text:
    "✓ Approved 3 blocks" }`, counting the day's proposed blocks (`proposedOn`). Skip returns
    `{ changes: [{ rpc: "skip_proposal", args: { d, rev } }], text: "Skipped. Plan in /plan when
    you're ready." }`. The webhook calls the function, which refuses a revision that moved on in
    the meantime.
  - A change may now be `{ rpc, args }`, which the webhook sends as a PostgREST rpc call.
- **The `proposal` message** goes out for `morning` revisions only, as in v4, once per
  `created_at`. `replan` revisions get the replan message instead.
- **The replan message** (`kind: "replan"`, `block_id: null`, `send_at` = the revision's
  `created_at`): for a pending `replan` revision whose proposed blocks differ, as a set of
  `{ task_id | habit_id, starts_at, ends_at }`, from the previous revision's when that one was
  pending (its status is `superseded` by then), or from none when it was approved or there is none. At most 4 a day (`replanSent`), 8 am to 11 pm,
  outside the budget. Its text:
  ```
  Replan: a busy time landed on a block, new mail.
  + 4:00 pm · HW3 (45 min)
  − 2:00 pm · Gym
  Couldn't fit: Lab 4.
  ```
  `+` lines are blocks new in this revision, `−` lines blocks gone from the previous one, each
  earliest first, at most 6 of each. Its buttons are the plan buttons.
  **Fix:** the first line says what changed where the stored rows allow. The snapshot gains
  `replanChanges`, the `{ reason, ref }` rows the revision consumed (`consumed_day`,
  `consumed_rev`). A `busy_overlap` row (its ref now the new busy time's span,
  `"<starts_at>/<ends_at>"` in UTC, from `busyChange`) reads "Busy 2:00–3:00 pm now overlaps
  Gym", naming the earliest approved or previous-revision block it overlaps ("Busy 2:00–3:00 pm
  now" with none); a `*_due_soon` row (ref the task's `source_uid`) reads "HW3 due Thu". At most
  3 such phrases, titles cut to 30; a reason with one loses its fixed words, and every other
  reason, a title `linkish` refuses, or a ref with nothing stored keeps them: "Replan: Busy
  2:00–3:00 pm now overlaps Gym, HW3 due Thu, new mail." No mail text or address is used, and
  the fire payload stays fixed names and counts.
- **The Finished? check** (`kind: "finished"`), for each of today's approved blocks:
  - due at the block's `ends_at`, when its start nudge went out (a `start` row at its current
    `starts_at`), its task isn't done, the day isn't shut down (`day.shutdown`), and `ends_at`
    is before 23:00;
  - sent up to 30 minutes late (`FINISHED_LATE`), once per `send_at`;
  - **Fix:** it has its own budget, `FINISHED_BUDGET` = 8 a day (Finished? rows in today's
    log), and takes no slot of the nudge budget, so start nudges and snoozes using up theirs
    never starve it;
  - text `"Finished? · OS homework"`, buttons **Finished** (`finished:<block id>`), **More
    time** (`more:<id>`), **Didn't start** (`nostart:<id>`) and **Tomorrow** (`tomorrow:<id>`).
  - `readTap` reads these four as `{ action, block_id, … }`, as "done:" and "snooze:" are.
- **The Finished? answers** (`handleTap`). A missing block gives "That block is no longer on the
  plan."; a done task gives "✓ Done", both with no changes.
  - **Finished:** v4's Done changes, plus `{ table: "actuals", insert: { day, task_id, block_id,
    kind, est_min, minutes } }`. `minutes` adds, over the task's approved blocks that started
    before `now`, the time from start to the earlier of end and `now`, rounded. `kind` is
    `paceKind(task)`. Text: `"✓ Done in 45 min · OS homework"`.
  - **More time:** when 30 minutes from `ends_at` overlap no busy time and no other approved
    block, and end by 23:00: `{ table: "blocks", id, update: { ends_at } }`, plus a
    `gcal_pending` insert `{ gcal_id, ends_at }` when the block has an event. Text: `"More time:
    until 10:45 am · OS homework"`. The next Finished? follows at the new end. Proposed blocks
    don't count as taken. When the slot isn't free: `"The next 30 min aren't free · OS
    homework"`; past 23:00: `"Too close to quiet hours · OS homework"`; no changes either way.
  - **Didn't start:** no changes; text `"Left open · OS homework"`.
  - **Tomorrow:** the task's blocks today that haven't started are deleted (proposed ones too;
    with `gcal_pending` `{ gcal_id, ends_at: null }` for those with an event). A task on a day
    with no `at_time` rolls: `{ rpc: "roll_tasks", args: { ids: [task_id], target: <tomorrow> }
    }`. Any other task moves: `{ table: "tasks", id, update: { day: <tomorrow>, list: null } }`.
    Text: `"Moved to tomorrow · OS homework"`.
  - **Decided:** only Finished writes `actuals`; every answer is logged in `feedback` (L1).
- **The brief** adds, in this order after its at-risk line: the weather line (`weatherLine`,
  when `weather` has periods), `"Calendar: No classes, Last day to withdraw."` (today's
  academic entries, at most 3), v4's plan lines (now with "Couldn't fit" and "Task to add"),
  and `"Awaiting reply: 2 (Ana Ruiz, Prof. Kim)."` (names cut to 30, at most 3).

#### `mail.mjs`, extended (M1, A1)

- `businessDays(fromIso, toIso, timeZone)` counts the Mondays to Fridays after `fromIso`'s local
  date, up to and including `toIso`'s.
- `automatedSender(headers)` is true when the From address's local part is like `noreply`,
  `no-reply`, `donotreply`, `notifications`, `mailer-daemon` or `bounce`, or a `List-Id`,
  `List-Unsubscribe`, `Auto-Submitted` (not `no`) or `Precedence: bulk|list|junk` header is
  present.
- `replyState(thread, timeZone, now)` takes `{ account, thread_id, messages: [{ id, date,
  labels, from, to, automated }] }` and returns `{ state, since, message_id, who }` or null:
  - from the newest message not in `SPAM` or `TRASH`;
  - `owed` when it isn't `SENT`, isn't automated, and `businessDays(date, now) >= 2`; `who` is
    the From display name;
  - `awaiting` when it is `SENT` and `businessDays(date, now) >= 3`; `who` is the first To
    display name;
  - a display name is the part before `<`, unquoted; with none, the address's local part.
  - **Decided (M1):** null when that newest message carries `CATEGORY_PROMOTIONS`,
    `CATEGORY_UPDATES`, `CATEGORY_SOCIAL` or `CATEGORY_FORUMS` (`skippedCategory(labels)`), so
    the categories spec 47 skips never reach Reply owed or Awaiting reply.
- `mailChanges(added, owed)` (M1) gives the mail sync's `changes` rows, `added`'s first:
  - `added`, the messages new since `history_id`, as `[{ id, labels, automated }]`: one
    `mail_new` (weight 2, `ref` the id) per message that isn't `SENT`, `SPAM` or `TRASH`, isn't
    automated and isn't in a skipped category;
  - `owed`, the threads whose state turned `owed` this sync (not `owed` at the same message
    before), as `[{ message_id, known }]`: one `mail_owed` (weight 8, `ref` the message id) per
    known sender's thread; an unknown sender's adds nothing more.
- `senderHash(address, salt)` returns the hex SHA-256 of `salt + address.trim().toLowerCase()`
  (async, `crypto.subtle`). The salt is the function secret `SHEET_SENDER_SALT`.
- `assessmentSender(from)` returns `assessment` for hackerrank.com, codesignal.com,
  codility.com and hirevue.com, `interview` for karat.com, calendly.com and goodtime.io, each
  with any subdomain, and null otherwise.
- `messageSummary` gains `known` (boolean) and `reply_state` (`'owed' | 'awaiting' | null`), set
  by mail-mcp from `known_senders` and `reply_state`.

#### `sources.mjs`, new (W1 creates it; SRC1–SRC3 add to it)

- `weatherPeriods(geojson)` maps an NWS `forecastHourly` response
  (https://www.weather.gov/documentation/services-web-api) to `[{ start, end, temp_f, pop,
  short }]`: `start` and `end` as `toISOString()`, `temp_f` the temperature (a `C` unit
  converted, rounded), `pop` the `probabilityOfPrecipitation.value` (null is 0), `short` the
  `shortForecast`.
- `weatherAlerts(geojson)` maps `/alerts/active` features to `[{ event, starts, ends }]`:
  `starts` is `onset`, or else `effective`; `ends` is `ends`, or else `expires`; both
  `toISOString()`.
- `weatherLine(periods, alerts, day, timeZone)` returns the brief's line, or null when no period
  starts on `day` from 08:00 to before 23:00:
  - **Spans:** periods in that range with `pop >= 40`, joined while each starts when the last
    ends. A span reads `"<Kind> <span> (<max pop>%)"`, where Kind is `Snow` when any of its
    periods' `short` says snow, else `Storms` for thunderstorms, else `Rain`, and the span is
    written as `formatSpan` writes it from the first start to the last end. Up to 3 spans, joined
    with ", ".
  - **Temperature:** `"<min>–<max>°F"` over the same periods, or `"<t>°F"` when they are equal.
  - **The line:** `"Weather: Rain 2–5 pm (70%), 41–54°F."`, or `"Weather: dry, 41–54°F."` with no
    span. Alerts whose time overlaps `day` add `" Alert: Wind Advisory."` (distinct events, at
    most 2, joined with ", ", each skipped when `linkish`).
- `weatherHours(periods, day, timeZone)` returns read_planner's `weather`: the periods starting on
  `day` from 07:00 to before 23:00, as `[{ at: start, temp_f, pop, short }]`.
- `githubTaskChanges(items, { tasks, seen, orgs, today })` takes GitHub search results
  (`is:open review-requested:@me` and `is:open assignee:@me`, merged) and returns `{ insert,
  update, close, seen, changes }`, as `courseTaskChanges` does:
  - only repositories in `orgs`; `source = 'github'`, `source_uid` the item's `html_url`,
    `link` the same, list "GitHub", `public = false`;
  - title `"Review: <title>"` for a pull request, `"<title>"` for an issue, through `cutTitle`;
    `due` from the milestone's `due_on`, else null; never `body`;
  - `close`: the ids of undone GitHub tasks whose uid isn't in `items`, to be marked done;
  - an item listed twice (in both searches) counts once; `seen` is `[{ source, uid }]` per insert;
  - `changes`: one row per insert, reason `github_due_soon` (weight 8) when due within 48 hours,
    else `github_change` (3), `ref` the uid.
- `jiraTaskChanges(issues, { tasks, seen, site, today })` does the same for a JQL search
  (`assignee = currentUser() AND statusCategory != Done`): `source_uid` the key, `link`
  `https://<site>/browse/<key>`, title `"<KEY> <summary>"`, `due` from `fields.duedate`, list
  "Jira". `issues` is the response's `issues` array; `fields.description` is never read.
  - **Decided (SRC1):** work-sync closes nothing on a run whose list may be cut short (a GitHub
    search with `incomplete_results` or more than 100 results, Jira pages left after 5), and
    skips a source with no token. `githubOrgsFromInput(value)` parses Settings' orgs field
    (comma or space separated, lower case, once each; undefined when one isn't a GitHub login).
    A GitHub or Jira task's source icon on /plan links to `link`.
- **Slack no longer feeds Needs you.** Needs you is mail and Jira only. slack-sync still runs
  its two searches (`<@USERID> after:<date>` and `to:me after:<date>`, from the day before its
  last good sync) so `feed_state` shows whether the Slack token works, and writes nothing else:
  no `needs_you` row, no `feed_seen` id, no `slack_new` change. `slackNeeds` and `slackLink` are
  gone; `slack_new` stays a known reason only for rows logged before.
- `jiraNeeds(issues, { self, site, known, since })` takes a JQL search of the issues he is
  assignee, reporter or watcher of updated since `jiraNeedsSince` (feed-state.mjs: two days
  back, or the `jira-needs` feed's last good read when earlier, as JQL `updated >= -<minutes>m`;
  fields summary, status,
  assignee, creator, created, comment; `expand: "changelog"`) and his accountId (`GET
  /rest/api/3/myself`), and returns `needs_you` rows `{ source: 'jira', account: 'jira',
  message_id, link, sender, subject: "<KEY>: <summary>", why, kind }`. Never comment text. What
  counts:
  - an issue newly assigned to him by someone else: a changelog entry whose `assignee` item has
    `to` = his accountId (`message_id` `assigned:<history id>`), or an issue someone else
    created already assigned to him (`assigned:new:<issue id>`); kind `assigned`, why "Assigned it to
    you", link `https://<site>/browse/<KEY>`;
  - a comment by someone else that mentions him (an ADF `mention` node with his accountId), or
    any comment by someone else on an issue assigned to him (`comment:<id>`); kind
    `reply`, why "Mentioned you in a comment" or "Commented on your issue", link with
    `?focusedCommentId=<id>`.
  A `message_id` never holds the key, so an issue moved to another project gives no second row.
  Mentions count only on issues he is assignee, reporter or watcher of: a mention on any other
  issue isn't read, since JQL can't search for mentions.
  Left out: his own actions, status moves and other field changes (his site's statuses are To
  Do, In Progress, In PR Review and Done, none waiting on him), events before `since`, Done
  issues, events he has answered with a later comment, and ids in `known`.
  - **Decided:** work-sync reads them after the Jira tasks are saved, in its own try, recorded in
    `feed_state` as `jira-needs` ("Jira updates" in Settings): a failure there never drops the
    task changes or marks `jira` failed. It writes the rows and their ids in `feed_seen ('jira-needs', id)`, so
    one he marked done (and `nightly_roll` deleted) never returns. `jiraResolved(open, issues,
    self)` gives the open Jira rows to mark done: the issue is Done, he commented after the row
    was written, or an assigned issue is no longer his. It sees only issues the search returns,
    so a row for an issue reassigned away from him may stay open if he no longer watches it
    (until he marks it done, or `nightly_roll` drops it after 14 days). `jiraLink` (morning.mjs) is the link
    check, shared with /plan: https:// on `<name>.atlassian.net/browse/<KEY>`, at most with
    `?focusedCommentId=<digits>`.
- `handshakeBusy(events)` returns busy rows (`source = 'handshake'`) for parsed Handshake events
  whose summary starts with "Interview" or "Appointment" (case aside); other events are left out.
- `academicEntries(events, day, timeZone)` returns `[{ title, all_day }]` for parsed academic
  calendar events on `day`, in feed order, titles cut to 80 and skipped when `linkish`. An all-day
  event is on the days from its `start` to before its `end` (parseIcs gives both as dates); a
  timed one when it overlaps `day` in `timeZone` (parseIcs gives UTC). **Decided:** the zone is
  needed for timed events, which parseIcs returns as UTC instants.
- `enrollmentTask(enrollmentAt, timeZone)` (SRC3) returns the task for `settings.enrollment_at`,
  or null when it is null: `{ title: "Enrollment opens", day, at_time: "HH:MM", est_min: 15,
  public: false, list: null, source: 'enrollment', source_uid: 'enrollment' }`, `day` and
  `at_time` local. ical-sync upserts it on `(source, source_uid)`, so there is one such task, and
  leaves it alone once done.

#### `triage.mjs`, new (L1)

- `triageLabels(feedback)` turns `needs_you` feedback rows into labels `[{ account, message_id,
  needed }]`: per `(ref.account, ref.message_id)`, the newest row by `at` decides: `done` is
  `needed: true`, `not_needed` is `needed: false`, `undo` leaves no label. In order of each
  message's first row.
- `scoreTriage(items, labels)` compares a run's Needs you items (`[{ account, message_id }]`) with
  labels and returns `{ caught, missed, wrongly_shown }`, each a list of `"<account> <message_id>"`
  keys, once each: `caught` the items labelled needed, `missed` the labels needed that no item
  matches (label order), `wrongly_shown` the items labelled not needed (item order). Unlabelled
  items are in none. A small CLI (`tools/triage-score.mjs`) runs it on the live tables read-only.
- `neverOffers(feedback, rules)` returns the sender hashes /plan offers "Never show mail from
  <name>" for, sorted: those with at least two different messages whose label (as
  `triageLabels`) is not needed, unless a `sender` rule (either action) holds the hash. Address
  and domain rules are plain text the browser can't hash without the server's salt, so they
  don't count here (a never one drops the mail at submit anyway). Rows with no `sender_hash`
  count for nothing.
- **Decided (L1):** `tapFeedback(tap, snapshot)` gives the row a Telegram tap logs (Approve all or
  Skip on the pending revision, each Finished? answer), or null; telegram inserts it after the
  tap's changes, and not when a newer plan refused it. `needsFeedback(row, action)` gives /plan's
  Needs you row. `ruleCovers(rule, sender, hashOf)` and `neverRule(rules, sender, hashOf)` are
  the match checkProposal drops by.
  `tools/triage-score.mjs <run.json> [days]` scores a run file (a list of `{ account, message_id
  }`, or a submit_proposal input) against the labels of the last 14 days' feedback; done
  `needs_you` rows go hourly, so the live table can't give a past run's items.

### Edge Functions

| Function | Called by | Auth | Does |
|---|---|---|---|
| `calendar-connect` | /plan Settings | as `mail-connect` | `/start` and `/callback` for the free/busy grant |
| `busy-sync` | `sheet-busy` | `x-sheet-cron` | free/busy → `busy` (source calendar), `busy_as_of`, a busy change |
| `mail-sync` | `sheet-mail` | `x-sheet-cron` | history → `reply_state`, `message_senders`, `known_senders`, mail changes |
| `work-sync` | `sheet-work` | `x-sheet-cron` | GitHub and Jira → tasks, changes; Jira updates → `needs_you` rows |
| `slack-sync` | `sheet-slack` | `x-sheet-cron` | Slack → `feed_state` only (no longer Needs you) |
| `ical-sync` | `sheet-ical` | `x-sheet-cron` | Handshake → `busy` (source handshake, `handshake_sync_save`); academic → `academic_days`; `enrollment_at` → its task |
| `weather` | `sheet-weather` | `x-sheet-cron` | NWS → `weather_cache` |
| `telegram` | as before | as before | plus the replan decision and fire, Finished?, replan messages, rpc changes |
| `planner-mcp` | as before | as before | read_planner and submit_proposal with the v5 fields |
| `mail-mcp` | as before | as before | search results gain `known` and `reply_state` |
| `message` | /plan's message box | the owner's session, as `calendar-connect` | saves a message to Claude and fires the morning task ([sheet-messages.md](sheet-messages.md)) |

- **Every sync** records itself in `feed_state` under its source name (`freebusy`, `gmail`,
  `github`, `jira`, `jira-needs`, `slack`, `handshake`, `academic`, `weather`), never with a URL or token in
  `error`. One with no secret returns `{ ok: true, skipped: "not connected" }` and writes
  `feed_state` with `ok = null, error = 'not connected'`.
- **calendar-connect** asks for `openid email https://www.googleapis.com/auth/calendar.freebusy
  https://www.googleapis.com/auth/calendar.events.readonly
  https://www.googleapis.com/auth/calendar.app.created` (the last two are /plan's sign-in scopes,
  `SCOPES` in api.mjs) with `access_type=offline`, `prompt=consent` and `login_hint` the owner's email, and accepts
  the grant only when the ID token's verified email is `settings.owner_email`. **Decided:** the
  identity scopes are there only to prove whose account it is.
  **Decided (S1):** it shares mail-connect's `MAIL_STATE_SECRET` and `mail_connect_states`, its
  state carries `grant: 'calendar'`, and it returns to `/plan/?calendar=connected` or
  `?calendar=error&reason=…`. A calendar Google answers with `errors` makes the `freebusy` feed
  fail ("1 calendar couldn't be read") while the other rows are still saved.
  **Fix (Google token):** the Google token from /plan's sign-in lasts an hour and Supabase never
  refreshes it, so /plan used to show "needs reconnecting" an hour after every Connect.
  calendar-connect's `POST /token` (the owner's session token in `Authorization`, checked as
  `/start`; CORS for the site) refreshes the stored grant and answers `{ access_token, expires_in }`
  only, with `Cache-Control: no-store`: never the refresh token, and tokens are never logged.
  It answers 403 `not-owner`, 409 `not-connected`, 409 `needs-scopes` (the grant lacks
  `calendar.events.readonly` or `calendar.app.created`: a grant from before this fix, or one
  unticked), or 502 `refused` (which sets `calendar_account.last_error`). The rules are
  `serveToken` in `src/sheet/calendartoken.mjs`. In the browser, `src/sheet/gtoken.mjs` uses the
  sign-in's token while it lasts, then `/token` (one call however many requests want it, kept
  5 minutes short of `expires_in`, no new ask for a minute after a failure), and on a Google 401
  drops the token and retries once with a fresh one. The stale-events banner shows only when no
  token can be had; its button, "Reconnect Google Calendar in Settings", opens Settings and goes
  to calendar-connect's consent screen. Settings → Calendar says "Reconnect to let /plan read
  events." while `/token` answers `needs-scopes`. busy-sync is unchanged: the callback still
  requires `calendar.freebusy`, and freebusy.query works the same with the wider grant.
- **busy-sync** refreshes the token, posts `freeBusyRequest`, then in one call replaces the
  `calendar` busy rows from now to 7 days ahead with `freeBusyRows`, stamps `busy_as_of`, and
  writes `busyChange`'s row, given today's shutdown line. A refused refresh sets `calendar_account.last_error` and a failed
  `freebusy` feed, which raises the feed alert. The browser save stays, and replaces only
  `source = 'calendar'` rows.
  **Block mirror (2026-11):** on the same grant it then brings the "Time blocks" calendar in
  line with `blocks` (`src/sheet/block-mirror.mjs`, `mirrorSteps`): each `gcal_pending` row is
  applied and cleared (404 or 410 counts as done), then every approved task block with no event
  that hasn't ended gets one, claimed with `gcal_id=is.null` so /plan's own `createMissed` never
  doubles it (the loser deletes its event). Before, only an open /plan made those events, so an
  auto-approved morning plan never reached his calendar on a day he didn't open the page. Its
  run is the `blocks` feed row ("Time blocks to Calendar"), apart from `freebusy`; with no
  `settings.gcal_calendar_id` yet it writes nothing.
- **mail-sync** calls `users.history.list` from `history_id` (a 404 resets it from
  `users.getProfile`), then `messages.get` with `format=metadata` and `metadataHeaders` From, To,
  List-Id, List-Unsubscribe, Auto-Submitted and Precedence, never `full` or `raw`. It skips
  `CATEGORY_PROMOTIONS`, `CATEGORY_UPDATES`, `CATEGORY_SOCIAL` and `CATEGORY_FORUMS`.
  **Decided (M1):** every Gmail read also names its `fields` (mail.mjs's `metadataQuery`), since
  metadata replies otherwise carry `snippet`, a piece of the text. History is read whole per
  touched thread (`threads.get`, format=metadata). Business days pass only at local midnight, so
  the first good run of each local day (and a full sync) also sweeps: `messages.list` with
  `newer_than:14d -in:drafts`, then each thread's newest message. A full sync logs no changes.
  **Fix:** a run reads at most 50 touched threads (`threadsToRead(threads, more)`); when it cuts
  any off, or history pages are left over, the run is a full sync (fresh `history_id`, a sweep),
  so the threads it skipped are swept rather than lost.
  mail.mjs adds `parseAddresses`, `metadataQuery`, `syncMessage`, `syncThread`,
  `historyChanges`, `newestPerThread`, `replyDiff` and `searchMarks` for it and mail-mcp.
- **The replan tick** in `telegram`'s send job: it reads the state, runs `shouldReplan`, and on
  fire claims the replan with `claim_replan(d, reasons, counts, ids) returns uuid` (service key
  only), which in one transaction inserts the `replans` row (result null) and sets `replan_id` on
  the open changes in `ids`, or returns null when another claim holds: a row for d still sending
  or `started` under 60 minutes ago, or a `retry_after` still ahead. On null the tick holds
  (`claimed`). Then it calls routine-fire.mjs's `fireRoutine(fetch, { routineId:
  SHEET_ROUTINE_ID, token: SHEET_ROUTINE_TOKEN, trigger: "replan", counts }, now)` and writes
  `fireOutcome(out, thrown)` (replan.mjs): `started` and the session id, `failed` and the error
  type (a throw is `failed` with its message, cut to 300), or `rate_limited` with `retry_after`
  set to `retry_at`. On `failed` or `rate_limited` it unties the row's changes (`replan_id`
  null), so they are weighed again. No replan fires before `retry_after`, and a request is never
  retried without a new `replans` row. The token lives only in the function's env.
- **`read_planner()`** returns `planSnapshot` as above.
- **`submit_proposal({ day, replaces, read_at, blocks, habits, needs_you, picks, note, couldnt_fit,
  suggested })`** reads `message_senders` for the submitted items, runs `checkProposal`, and on
  success calls `apply_proposal` and returns `{ ok: true, rev, blocks: n, habits: n,
  needs_you: n, dropped: [message_id] }`.

### /plan

- **Settings** gains rows for: the calendar (Connect or Reconnect, and "Busy times saved 4 min
  ago" from `busy_as_of`), replans on or off, the workload cap (in hours, 1–16, step 0.5), pace
  per kind ("Course tasks: took 1.4× your estimate (median of 12) · most ran 1.1–1.9×", or "Course: 3 of 5 needed"), habits, triage rules, the
  enrollment time, and a status row for each source in `feed_state`.
- **Needs you** gains Not needed (with undo) beside Done on mail rows, Jira rows with the
  kanban icon, an "Open in Jira" link only when `jiraLink` passes, and an "Assigned to you"
  group (Jira rows offer no Not needed and log no triage feedback: that learning is by mail
  sender). Slack rows never show (it reads `source=in.(mail,jira)`). It also gains an "Awaiting reply"
  group, and on a row with a suggestion, "Add task". After two `not_needed` feedback rows with the
  same `sender_hash`, it offers "Never show mail from <name>" (the name its Needs you rows carry),
  which adds a `never` rule `{ match: "sender", pattern: <hash>, label: <name> }` on confirm.
  Settings lists a sender rule by its label.
- **The proposal banner** shows "Revision 2" beside "Claude proposed 3 blocks", and the couldn't
  fit titles. **Fix:** while the revision is pending, its notes also list each suggested task,
  `"Task to add: HackerRank assessment (due Nov 7)"` (`suggestedLine`, as the brief's).
- **Approve all** (fix) on a pending revision calls `approve_proposal(d, rev)` (`approveAllCall`
  in morning.mjs), as Telegram's Approve all does, so the revision becomes `approved` and its
  suggested tasks are made; then the week and the notes reload, and the approved blocks get
  their Google events as off-page approvals do. Without a pending revision it approves each
  proposed block, as in v4. Approving or moving a single block is unchanged.
- **Icons:** `repeat` (habit), `github` and `kanban` (Jira), from Lucide; GitHub and Jira tasks
  get source edges like course tasks.
- **The load bar** takes `workload_cap_min` as its capacity.
- **/now** shows none of GitHub, Jira, Slack or habit items: habit blocks never reach
  `public_now`, and GitHub and Jira tasks are private.
- /plan stamps `settings.plan_edited_at` at most once a minute while it writes tasks or blocks.

### Event to-dos

Lisul plans from one list, so every Google Calendar event is also a row in its day's list on
/plan, in time order (`dayRows`, src/sheet/event-todos.mjs): all-day events first; then events
by start, tasks by `at_time` and tasks by their first approved block (else pending block), together; then the untimed
tasks in their order. The events are the ones /plan already reads (his main calendar, his extra
calendars, and "Time blocks" for the events a message made), minus The Sheet's own block events
(a block's `gcal_id`), whose tasks are already on the list. A row reads "9–10:15 am  Dentist"
with the calendar icon after the title and a checkbox; its menu has Open in Calendar and Hide. The gray event
list above the tasks is gone; the calendar still shows on Plan today's timeline and the strip.

A timed task shows its time "7–7:20 pm" at the right end of its details line, and an event under
its title (the restyle's calendar block, docs/sheet.md "The week"; screen readers hear "7 to 7:20 pm,
Register for classes"). It uses `taskSpan`, on the week's days and in Plan today. It starts at its `at_time`, else its approved
block's start, else its pending block's; it ends at that block's end, else `est_min` later, else
30 minutes later. The other details (source, clash ⚠, estimate, due date, lock) stay beside it.

```
event_todos  cal_event_key text primary key      -- calendar ID ":" event ID ("primary:abc123")
             day date not null                   -- the event's day; nightly_roll keeps 30 days after
             title_ai text (1-80)                -- Claude's concise title; no raw title is stored
             done boolean, hidden boolean        -- written only by /plan (an upsert of those fields)
             updated_at timestamptz
set_event_titles(d date, titles jsonb) -> int    -- upserts title_ai only; done, hidden and day stay
```

- Owner-only like every v5 table, in no public view.
- `submit_proposal` and `answer_messages` take `event_todos: [{ calendar_id, event_id, title }]`.
  `checkEventTodos` keeps titles of 1 to 60 characters, one line, with no link, at most 80 items;
  the saved ones are written after the revision or the answers, under plan_day (or today), and
  never block them: the result carries `event_todos` (the count) and `event_todo_errors`.
- /plan shows title_ai, else the raw title trimmed. Claude may read the main calendar under his
  address rather than "primary", so a title_ai also matches by event ID; done and hidden match the
  browser's own key only.
- Deploy in order: the schema, then planner-mcp, then /plan, then the prompt (its step 5b).

### The morning task

- `docs/sheet-morning-task.md` gains, by ticket: the window and locked blocks, `replaces` (V1);
  reasons and changes (R1); reply_state in place of its own Reply owed search (M1); paced
  minutes (P1); the cap, breaks, travel and couldn't fit (D2); habits (H1); triage rules (L1);
  suggested tasks (A1); weather (W1). The live routine is updated to match, and keeps exactly
  its two connectors.
- It reads the fire payload only as reason names and counts, as untrusted data.

## Oura

The plan starts when Lisul actually wakes, not at a fixed 07:00, and a rough night makes a
lighter day. Data comes from his Oura ring through Oura's API v2 (cloud.ouraring.com/v2/docs,
cloud.ouraring.com/docs/authentication). Terms are [Wake time and Typical wake](../GLOSSARY.md).

### Contract

- **Connect.** `oura-connect` (`/start` with his session and the owner check, `/callback` with a
  signed one-time state, both as `calendar-connect`). OAuth2 authorization code with PKCE (S256;
  the verifier waits in `mail_connect_states.verifier`, never in a URL), scope `daily` only,
  state `grant: 'oura'`, back to `/plan/?oura=connected` or `?oura=error&reason=…`. Secrets
  `OURA_CLIENT_ID`, `OURA_CLIENT_SECRET`, and `MAIL_STATE_SECRET` (shared).
- **Tokens.** Both live only in Vault (`oura_refresh`, `oura_access`), through
  `oura_token_save(refresh, access, expires_at, old_refresh)` and `oura_tokens()`, service key
  only. Oura's refresh tokens are single-use: `freshAccess` (src/sheet/oura.mjs) reuses an
  access token good for another hour, and otherwise refreshes and saves the new pair over the old
  refresh token before the access token is used. A save is retried once; if it still fails the
  run stops. A refused refresh (400/401) marks the grant broken (`oura_broken`, unless another run
  rotated it meanwhile), and Settings shows Reconnect.
- **Sync.** `oura-sync`, job `sheet-oura` at minute 4 of every 10, Vault URL `sheet_oura_url`,
  shared cron secret, off until the URL exists. Each run reads `/v2/usercollection/sleep` and
  `/daily_readiness` for the last 2 days (21 on the first run) through tomorrow, keeps only
  `sleep_nights { oura_id, day, type, bedtime_start, bedtime_end }` (upsert by `oura_id`) and
  `sleep_days { day, readiness, sleep_s }` (the longest long_sleep's `total_sleep_duration`), all
  in `oura_sync_save`, and records `feed_state` source `oura`. Owner-only reads, server-only
  writes, 60 days (`nightly_roll`). No webhooks yet: a night reaches Oura only once he opens the
  Oura app, so it can lag that plus up to 10 minutes.
- **Disconnect** (Settings) deletes `oura_account`; its trigger deletes both Vault secrets and
  every `sleep_nights` and `sleep_days` row.
- **Wake profile** (`wakeProfile`, src/sheet/sleep.mjs). Each wake day (local in
  `settings.time_zone`) takes its long_sleep, the latest-ending if several, or, with none, its
  longest sleep over 3 hours; naps, rest and deleted periods never count. Typical wake is the
  median of the newest 14 weekday and 14 weekend (a Saturday or Sunday wake) days, each null with
  fewer than 3. Today's wake is today's main sleep.
- **Window start** (`windowStart`): today's wake + 30, else the day's typical wake + 30, else
  07:00; rounded up to the quarter hour; never after 17:00; on today never before now. read_planner's
  `window.from`, checkProposal's earliest start and /plan's day start (dayCapacity, 9:30 am without
  Oura) all use it. read_planner says nothing more about his sleep (see Oura and AI).
- **Day rules** (`dayCap`): on a day with a `sleep_days` row, readiness under 70 takes 0.8 of the
  workload cap, 85 or more 1.1; a main sleep under 6 hours takes 0.85 and `break_after_min` 60.
  With both, the lower multiplier. Rounded to 15 minutes, and never below the day's approved task
  minutes. `dayCap`'s reason says why ("readiness 64, slept 5h40: lighter day"); read_planner's
  `day_rules.cap_reason` keeps only "lighter day" or "fuller day", or null. Late numbers only
  change later revisions.
- **Woke late.** apply_proposal saves each revision's `window_from`. When today's wake syncs 45+
  minutes after the newest pending or approved revision's `window_from` (07:00, or when it was
  read today, for a revision without one), oura-sync logs one change `{ kind: 'sleep', reason:
  'woke_late', weight: 9, ref: <the wake's instant> }`, once per wake, and the replan tick replans
  the rest of today, with its holds. The replan message says "you woke up at 10:20 am".
- **Telegram.** With sleep rows, quiet lasts until his wake today (or typical wake before it
  syncs), never before 8:00, and the brief goes 15 minutes after the wake, or 90 after the typical
  one while the ring hasn't synced; it goes once a day. The brief adds "Readiness 64, slept 5h40:
  cap 4h45." when the cap changed. Without sleep rows, nothing changes.
- **Oura and AI** ([ADR 0005](adr/0005-oura-data-never-reaches-claude.md)). Oura's agreement
  (§4(d)) bars giving its data to an AI model, so no Oura field or figure goes to the routine.
  read_planner carries only constraints code derives: `window.from`, `window.to`, the cap and
  break rule with a figure-free `cap_reason`, `bedtime` and `wind_down_from` as plain times, and
  the reason name `woke_late`. Messages with Oura numbers are composed by the telegram function.
- **Privacy.** Only the fields above, 60 days, never on /now, never shared or used to train or
  evaluate a model (cloud.ouraring.com/legal/api-agreement). /privacy says so.

### Wind-down

- **Bedtime** (`bedtimeFor`, src/sheet/bedtime.mjs). A night is the evening of its day: any time
  from noon to the next noon belongs to it, so 00:30 or 02:00 bedtimes are the night before's.
  Settings → Oura → Sleep sets `settings.bedtime_target` (a time, optional), `bedtime_ease`
  (default on) and `wind_down_on` (default on); a new target, or Ease in turned on, stamps
  `bedtime_set_on` with tonight. With a target and Ease in: start 15 minutes before his typical
  bedtime (the median of the newest 7 long_sleep `bedtime_start`s of nights before
  `bedtime_set_on`, rounded to the quarter hour, needing 3) and move 15 minutes earlier each night
  since, never earlier than the target; without enough nights, the target. Ease in off: the
  target. No target: the start of Oura's optimal bedtime window (`sleep_times`, the newest row up
  to the next day), else none. Wind-down off: none.
- **Sync.** oura-sync also reads `/v2/usercollection/sleep_time` and keeps only `sleep_times { day,
  start_offset, end_offset }` (seconds from that day's midnight) when `status` is `optimal_found`
  or `only_recommended_found`; 60 days; a refused read is skipped, not a failed run.
- **Planning.** read_planner's `window.to` is the earlier of the shutdown line (which itself
  follows wind-down, "Every to-do gets a time" below) and bedtime − 60 when that falls on plan_day; `day_rules.bedtime` and `wind_down_from` give both as "HH:MM" (or
  null). checkProposal holds blocks and habits to `window.to` and names wind-down when it bites.
- **Telegram.** "Wind down: lights out at 12:30 am. Wrap up and put the screens away." at
  bedtime − 60 (until bedtime) and "Bedtime: lights out now. Sleep well." at bedtime (until 30
  minutes after), once each a night (kinds `wind_down` and `bedtime`, logged on the night's
  day), through quiet hours, outside the nudge budget. Off with nudges or wind-down off, and once
  a synced Oura sleep has begun after wind-down started.
- **/plan.** Today's column shows "Wind down 11:30 pm · Bed 12:30 am"; Settings shows "Tonight:
  bed 2:15 am, easing 15 min earlier a night toward 12:30 am".

### Day numbers, tips and the ring

- **Day numbers.** oura-sync also reads `/daily_sleep`, `/daily_activity` and `/daily_stress`, and
  keeps per day in `sleep_days`: `sleep_score`, `efficiency`, `deep_s`, `rem_s`, `rhr_low`,
  `rhr_avg`, `hrv_avg` (the day's longest long_sleep), `temp_dev` (daily_readiness),
  `activity_score`, `steps`, `stress` (`day_summary`), and `contributors` (the sleep and
  readiness contributor scores by Oura's names, integers). A refused read is skipped.
- **/plan.** Each past day's and today's header gets one quiet chip line, "☾ 82 · ⚡ 86 · 7h 40m",
  scores in Oura's bands (85+ optimal `--accent`, 70-84 good, under 70 `--warn`), named for screen
  readers ("Sleep score 82, good"). It opens a dialog (lazy `oura-popover.mjs`) with the full set,
  each with a 7-day sparkline, "How to raise it" (1-2 tips with a "why" link to Oura's article),
  and "Sleep this week": 7 nights of bed-to-wake bars against the bedtime target and each one's
  spread ("Bedtime ±42 min · Wake ±15 min"). Settings → Oura → Sleep this week opens it for today.
  Today's chip adds "late nap 5:10–6:20 pm" (a `late_nap` ending after 6 pm) and "1 tip". /plan
  re-reads the numbers every 10 minutes while it shows. Never on /now.
- **Tips** (`pickTips`, src/sheet/tips.mjs): one tip per contributor from Oura's guidance, with
  his own times (bedtime, wind-down, target, gym). A day takes its lowest contributors under 70,
  at most 2, leaving out any picked on the 2 days before (worked forward from 13 days back).
  The brief adds "Tip: …" and Wind down adds today's first evening tip (timing, latency,
  recovery_index and others marked evening), composed by the telegram function.
- **Brief.** "Sleep score 82, good." from today's row.
- **Bedtime window.** `sleep_times.hint` keeps Oura's `recommendation`; the marker and Settings
  add "Oura: 12:15–12:45 am, earlier bedtime".
- **Wake alarm** ([sheet-alarms.md](sheet-alarms.md)). A web page can't set an iPhone Clock alarm,
  so Settings → Oura → Sleep has "Set iPhone alarm for 9:40 am": a `shortcuts://run-shortcut`
  link that runs his "Sheet Alarm" shortcut with the time as text, and its Create Alarm action
  sets it. The time (`alarmFor`, src/sheet/alarm.mjs) is the next morning's typical wake
  (weekday or weekend median, rounded down to 5 minutes), else 30 minutes before
  `SHEET.dayStartAt`. Only that derived time leaves the page (ADR 0005 holds: no Oura figure).
  No server endpoint and no daily automation yet (see sheet-alarms.md).
- **Workouts** (scope `workout`; oura-connect now asks for `daily workout`). `ring_workouts {
  oura_id, day, starts_at, ends_at, activity }`, strength-type and generic activities only, never
  calories or intensity. A 401/403 sets `oura_account.workouts_ok = false` and Settings says
  "Reconnect to add workouts". A workout overlapping a Gym habit block (or a lifting one on its
  day) ends it as a Done tap does (`gymMatches`, src/sheet/ring.mjs; Google through
  `gcal_pending`). The gym page shows "Ring: 1h 12m" for today.
- **Rest Mode** (`/rest_mode_period`, `rest_periods { oura_id, start_day, end_day }`, no episode
  tags). While on, the cap is 40% of the base and only firm habits are offered; after, it eases
  back evenly over as many days as it lasted, at most 7 (`restMode`). `cap_reason` is "rest mode"
  or "easing back from rest mode".
- **Ring battery.** `/ring_battery_level?latest=true` each sync; only `oura_account.ring_low`
  (under 20% and off the charger) and when it was checked. Wind down adds "Charge your ring."
  when the last check, within 30 minutes, was low; "After a late nap, keep to your bedtime." after
  a late nap.

### Deploy

1. Run `supabase/schema.sql` in the SQL editor (it adds the Oura section, `apply_proposal`'s
   `window_from` and the `sleep` change kind), then deploy `planner-mcp`, `telegram`,
   `oura-connect` and `oura-sync` with `--use-api --no-verify-jwt`, and the site.
2. **[Lisul]** At cloud.ouraring.com/oauth/applications, register an app with the redirect URI
   `https://bmbsvvprpfdbvalnkowp.supabase.co/functions/v1/oura-connect/callback`, exactly, and
   scope `daily`.
3. **[Lisul]** Set `OURA_CLIENT_ID` and `OURA_CLIENT_SECRET` in Supabase → Edge Functions →
   Secrets.
4. **[Lisul]** /plan → Settings → Oura → Connect.
5. Once `oura_account` has its row, add `sheet_oura_url` to Vault
   (`https://bmbsvvprpfdbvalnkowp.supabase.co/functions/v1/oura-sync`). `tools/sheet-v5-setup.sh`
   walks through 2-5.
6. Update the live routine's prompt from docs/sheet-morning-task.md.

## Every to-do gets a time

Lisul wakes between noon and 4:30 pm, so a 5 pm shutdown left almost no plan window, and blocks
waiting for Approve all never got events or nudges. Three changes, built on the contracts above.

### Shutdown follows wind-down

- **`shutdownFor(day, { line, settings, sleep, sleepTimes, tz })`** (src/sheet/bedtime.mjs)
  returns the day's shutdown line, "HH:MM": `line` (`days.shutdown_at`, moved by hand) when set;
  else, with wind-down on and a bedtime (`bedtimeFor`), bedtime − 60, kept between 17:00 and
  23:00; else `SHEET.shutdownAt` (17:00). A wind-down after midnight gives 23:00.
- Every user of the line takes it from there: planSnapshot's `shutdown` and `window.to` (and so
  checkProposal), `replanState`'s `shutdown` (it now takes `today`, `sleep` and `sleepTimes`;
  the telegram replan tick reads `sleep_nights` and `sleep_times` for it), the check-in nudge,
  and /plan's `shutdownAt` (Plan today, the Plan dialog's day and line, the Shut down button).

### Auto-approval

- `settings.auto_approve boolean not null default true`; /plan → Settings → Auto-approve
  toggles it. read_planner carries `auto_approve` (`settings.auto_approve !== false`).
- With it on, submit_proposal calls **`auto_approve_proposal(d date, rev int) returns int`**
  (owner, `security invoker`) right after `apply_proposal`: it sets `blocks.auto = true` on d's
  proposed blocks, then returns `approve_proposal(d, rev)`, so the revision is `approved`, its
  suggested tasks are made, and its blocks are approved exactly as Approve all does them: they
  get Google events when /plan next loads (off-page approvals) and block-start nudges. Its
  result gains `approved` (and `approve_error` if the call failed; the revision then stays
  pending). With it off, nothing changes from above.
- **`blocks.auto boolean not null default false`**: a block a run approved by itself. **Decided:**
  locking these would leave a replan nothing to move (a busy time landing on one, or a late
  wake, could only add blocks around it), so an auto block stays the plan's until it starts or
  Lisul touches it:
  - planSnapshot sends an auto block that hasn't started as `proposed: true, auto: true`, so
    checkProposal treats it as replaceable (no overlap error, not in the cap's locked minutes).
  - `apply_proposal` deletes d's auto blocks that start after `now()`, alongside the proposed
    ones, and queues each one's Google event for deletion (`gcal_pending`, `ends_at` null).
  - /plan's `saveBlock` (moving, resizing or approving a block) clears `auto`, so a block he
    moved stays put. A started auto block, and any block approved by hand, is locked as before.
- Telegram's plan and replan messages, with their Approve all and Skip buttons, go only for a
  pending revision, so with Auto-approve on the brief's block count is what he sees.

### Every untimed to-do gets a time

- The routine (docs/sheet-morning-task.md, step 5) gives a block to every task with day plan_day
  and no `at_time` that fits, by due date then `paced_min`, within the busy gaps, break rule and
  cap. One that can't fit goes in submit_proposal's **`next_day`** ([task_id], at most 50), and
  the note names it; at-risk ones still go in `couldnt_fit`.
- checkProposal checks each `next_day` id: one of the snapshot's tasks, on plan_day, no
  `at_time`, no block in the revision, no approved block, and due after plan_day (one due by
  then is refused: "put it in couldnt_fit instead", since moving it would pass its deadline). It returns them as `next_day`
  (not one of apply_proposal's arguments).
- After apply_proposal, planner-mcp calls **`move_to_next_day(d date, ids uuid[]) returns int`**
  (owner, `security invoker`): each undone, untimed task among `ids` on d moves to the bottom of
  d + 1. It is not a roll (`rolls` is unchanged). The result gains `next_day` (the count moved).

### Deploy

1. In the SQL editor, run the additive part: the two `alter table … add column if not exists
   auto` / `auto_approve` lines, the `apply_proposal` definition (13 arguments, as it stands),
   and `auto_approve_proposal` and `move_to_next_day` with their grants. Or the whole of
   `supabase/schema.sql`, which is safe to re-run.
2. Deploy `planner-mcp` and `telegram` with `--use-api --no-verify-jwt`, and the site.
3. Paste the prompt from docs/sheet-morning-task.md into the live routine.

## Horizon planning

[sheet-horizon.md](sheet-horizon.md) spreads each due task's work over the days to its due date
and wires into the contracts above: `planSnapshot` tasks gain `horizon` (`today_min`, `state`,
`slack_min`, `short_min`, `finish_day`), and a task with minutes on plan_day joins `tasks`;
`checkProposal` holds such a task's blocks to `today_min` instead of `paced_min` and keeps it out
of `next_day`; `atRisk` reads its state (tight or won't fit); the brief gains a "Won't fit" line
and Telegram a budgeted `horizon` message. The re-flow runs in the telegram tick and in
read_planner. [sheet-projects.md](sheet-projects.md) adds projects: a due date and an estimate
split into ordered steps, each a task the horizon plans in order.

## Day rules and first steps

Research-backed rules for how a day is blocked and followed through (2026-11-05). W is the wake
the plan counts from (today's wake on today, else the typical wake: `wakeOn`, sleep.mjs) and B
is tonight's bedtime (bedtime.mjs). Both stay on the server (ADR 0005): read_planner carries only
the times worked out from them, as "HH:MM" or null.

### read_planner (`planSnapshot`)

- `window.to` = the earliest of the shutdown line, B − 60 (wind-down) and W + 16 h.
- A **short night** is a main sleep under 6 hours, or a **sleep debt**: the mean sleep of the
  three nights ending on plan_day under 6.5 hours (`sleepDebt`, all three nights needed). Both
  give the lighter day (0.85 of the cap, a break after every 60), as `dayCap(base, day,
  approved, debt)`. planner-mcp reads plan_day's and the two days before's `sleep_days` rows; the
  horizon re-flow does the same for today's cap. The brief's cap line still reads only last
  night.
- `day_rules` gains: `light_until` (W + 90, W + 120 after a short night), `hard_work_from` (W +
  90), `hard_work_to` (W + 6.5 h, no later than B − 120), `hard_work_ends_by` (B − 120),
  `gym_admin_from` and `gym_admin_to` (W + 6.5 h to W + 9 h), `long_break_after_min` 180,
  `long_break_min` 15, `meal_after_min` 240, `meal_break_min` 30, `meal_from` and `meal_to` (the
  middle third of the window from `planStart`, its start before it is held to now, so a replan
  keeps the day's thirds) and `mail_admin_batches` 2.
- A task gains `light: true` when it is mail or admin, or its paced minutes are 30 or less, and
  `mail_admin: true` when it is mail or admin: a tag of mail, email, admin or errand(s), or a
  title word such as email, inbox, reply, respond, admin, paperwork, form or errand. A task with
  a source (course, GitHub, Jira) never is.

### checkProposal

Each rule is skipped when `day_rules` lacks its numbers, and each error names the block to move:

- **Light start:** a course, GitHub or Jira task that isn't light can't start before
  `light_until` (a task fixed at a time still starts then). Unknown kinds pass; the prompt asks
  for light tasks and the easy start of at most 30 minutes, with the hardest task next.
- **Long break:** task blocks under 15 minutes apart are one stretch, holding at most 180
  minutes of blocks; approved blocks count. 90/10 (60/10 after a short night) still holds.
- **Meal break:** with 240 minutes or more of task blocks on the day, `meal_from`–`meal_to` keeps
  30 free minutes. Busy times and non-meal habits take time; a habit named lunch, dinner, meal
  and so on is free. Refused only when a proposed block lies in the middle third.
- **Mail and admin:** their blocks, back to back (under 15 minutes apart, no other task block
  between) are batches, at most 2 a day.
- **Gym:** a habit ends by `window.to`, which is B − 60 or earlier, so a gym habit ends an hour
  before bed with no rule of its own.
- **first_step:** optional per block, text of at most 80 characters, one line, no link, not
  blank; the row carries it to `apply_proposal`, which stores it on the block.
- The preferred times (hard work, gym and admin) are the prompt's only.

### Telegram (`nudges.mjs`)

- A start nudge (and a snooze) of a block with `first_step` reads `Now: OS homework — first:
  open HW4, do Q1 (2:00 pm, 45 min)`; without one, as before.
- **Didn't start** offers the next free quarter hour today, at least 5 minutes on and not before
  he's up (quiet hours' morning end, 8:00 at the earliest), that holds the
  block's length by the shutdown line and quiet hours, clear of busy times (with 10 minutes of
  travel) and other approved blocks: `Next free slot: 4:15 pm (45 min) · OS homework` with
  **Move to 4:15 pm** (`move:<block id>:<start in epoch minutes>`) and **Tomorrow**. With no slot:
  `No free slot left today · OS homework` and **Tomorrow**, whose plan times it.
- **Move** checks the slot again, then moves the block: new times, `auto: false` (his own move
  locks it), `gcal_id: null`, and a `gcal_pending` delete of the old event, so /plan makes a new
  one. A slot taken or past since: `That slot isn't free any more · OS homework`.
- **Finished** already counts each block only up to the earlier of its end and the tap, so a late
  tap records the block, not the tap; the actuals row's `day` is now the block's day, not the
  tap's.

### Schema

```sql
alter table blocks add column if not exists first_step text check (char_length(first_step) between 1 and 80);
-- apply_proposal: the blocks recordset gains first_step text, inserted with each block.
```

### Deploy

1. Run `supabase/schema.sql` (the `first_step` column and `apply_proposal`), then deploy
   `planner-mcp` and `telegram` with `--use-api --no-verify-jwt`.
2. Paste the prompt from docs/sheet-morning-task.md into the live routine.

## Out of scope
## Out of scope

As spec 47: push notifications, solvers, Brightspace's API, scrapers, mail text on the server,
drafting or sending replies, moving blocks dragged in Google back, confidence scores and the
SimplifyJobs list.

## Quality bar

- Verification tests come first, in test/v5-*.verify.test.mjs, written from this contract with
  hand-worked expectations, all `{ todo: true }` until the ticket's implementer removes them one
  at a time. tools/test-schema.sh's v5 checks skip themselves until the schema they test exists.
  - Written now: test/v5-busy (S1), v5-revisions (V1), v5-pace (P1), v5-day (D2) and v5-weather
    (W1, with test/fixtures/nws-hourly.json), and tools/test-schema.sh's "v5 V1, revisions".
  - The other tickets' verification tests are written from this contract before each starts.
  - Two older tests were narrowed so v5's additions don't break them, with their expectations
    unchanged: the v4 planSnapshot shape test now compares v4's fields only, and nudges.test's
    late-repeat test looks only at repeats, since a Finished? check is due at a block's end.
- Each ticket keeps `npm test` and `npm run check` green, and /plan's script at or under 60 KB.
- tools/verify-sheet-v5.sh (Z1) checks, read-only: `busy_as_of` under 15 minutes old; at most 8
  plans today; every `replans` row has a result; anon refused on every new table; each connected
  source synced within its interval; the routine has only its two connectors.

## Setup

v5 goes live in one wave, from one sheet-v5 commit that holds every ticket (48–63): the schema,
then every function, then /plan, then the morning task's prompt. Nothing here has been run yet.
Steps marked **[Lisul]** need him; the rest an agent can do. Secrets are named here, never given:
Lisul pastes each value himself, in the Supabase dashboard (Edge Functions → Secrets).

```bash
REF=bmbsvvprpfdbvalnkowp
URL=https://$REF.supabase.co
SB="npx -y supabase@latest"
```

### Why it is one wave

- The V1 schema drops the v4 `apply_proposal(date, jsonb, jsonb, jsonb, text)` and keys
  `proposals` on `(day, rev)`. The live v4 planner-mcp calls the dropped function, so every
  submit fails until v5 planner-mcp is deployed, and once a day has rev 2, v4 Telegram and /plan
  read several rows for it. Run steps 4 to 6 back to back, outside the 6:07 run.
- v5 telegram, planner-mcp and /plan read `weather_cache`, `actuals`, `calendar_account`,
  `habits`, `reply_state`, `academic_days`, `changes`, `replans`, `couldnt_fit`, `rev` and
  `busy.source`, and write `finished` and `replan` nudges, `feedback` and `actuals`: the schema
  must come first.
- The prompt sends `replaces`, `couldnt_fit`, `habits` and `suggested`, so it goes after
  planner-mcp.

### Before

1. **Build from a clean checkout** of the commit, never a working tree:
   `npm ci && npm test && npm run check && bash tools/test-schema.sh` (test-schema needs Docker).
2. **Take a read-only baseline:** `bash tools/verify-sheet-v4.sh`; `$SB secrets list
   --project-ref $REF` (names only); and with `$SB db query --remote=$REF --read-only`, the names
   in `vault.secrets`, the jobs in `cron.job`, and `select count(*) from busy where starts_at is
   null or ends_at is null`, which must be 0, since S1 makes both `not null`. Save the morning
   task with `RemoteTrigger get` (prompt, connectors, triggers, including the API trigger). Pick
   a window clear of 05:45–06:45 America/New_York and of the brief time: midday, after today's
   plan is approved or skipped.
3. **[Lisul] Google Cloud**, on the project that owns the mail-connect OAuth client:
   - APIs & Services → Library: enable the **Google Calendar API**.
   - Credentials → that web client → Authorized redirect URIs: add
     `https://bmbsvvprpfdbvalnkowp.supabase.co/functions/v1/calendar-connect/callback`, keeping
     the mail-connect and Auth ones.
   - Google Auth Platform → Data Access: add `https://www.googleapis.com/auth/calendar.freebusy`
     (with `openid` and `email`). `calendar.events.readonly` and `calendar.app.created`, which
     calendar-connect also asks for, are listed already: /plan's sign-in uses the same client
     and asks for them (docs/sheet.md, setup step 2).
   - Audience: **In production**. In Testing, refresh tokens die after 7 days. Expect the
     "unverified app" screen at consent (ADR 0004).

### Deploy

4. **The schema:** `$SB db query --remote=$REF --yes --file supabase/schema.sql`. It is safe to
   re-run. It adds every v5 column and table in "Schema" above; the functions `apply_proposal`
   (the v5 signature), `approve_proposal`, `skip_proposal`, `turn_down`, `busy_sync_save`,
   `handshake_sync_save`, `calendar_account_save`, `calendar_refresh_token` and the
   `calendar_account_forget` trigger; the new `nightly_roll`; and the cron jobs `sheet-busy`,
   `sheet-mail`, `sheet-work`, `sheet-slack`, `sheet-ical` and `sheet-weather`. Each job does
   nothing until its Vault URL exists (step 7). **From here until step 5, submit_proposal
   fails.**
5. **The changed functions**, straight after: `planner-mcp`, then `telegram`, then `mail-mcp`.
6. **The new functions:** `busy-sync`, `calendar-connect`, `mail-sync`, `work-sync`,
   `slack-sync`, `ical-sync` and `weather`; and again `brightspace` and `campus` (they now log
   course and campus changes), `mail-connect` (it shares `_shared/google.ts`) and
   `routine-fire`. Every function deploys the same way:
   `$SB functions deploy <name> --use-api --no-verify-jwt --project-ref $REF --yes`.

   | Function | Function secrets it reads | Vault URL (job) |
   |---|---|---|
   | `planner-mcp` | `SHEET_SENDER_SALT` (fix: hashes triage rule patterns at submit) | — |
   | `telegram` | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `SHEET_CRON_SECRET`, `SHEET_ROUTINE_ID`, `SHEET_ROUTINE_TOKEN` | `sheet_telegram_url` (`sheet-telegram`) |
   | `mail-mcp` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SHEET_SENDER_SALT` | — |
   | `mail-connect` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MAIL_STATE_SECRET` | — |
   | `calendar-connect` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MAIL_STATE_SECRET` | — |
   | `busy-sync` | `SHEET_CRON_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `sheet_busy_url` (`sheet-busy`) |
   | `mail-sync` | `SHEET_CRON_SECRET`, `SHEET_SENDER_SALT`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `sheet_mail_url` (`sheet-mail`) |
   | `work-sync` | `SHEET_CRON_SECRET`, `SHEET_GITHUB_TOKEN`, `SHEET_JIRA_TOKEN`, `SHEET_JIRA_EMAIL`, `SHEET_JIRA_SITE` | `sheet_work_url` (`sheet-work`) |
   | `slack-sync` | `SHEET_CRON_SECRET`, `SHEET_SLACK_TOKEN` | `sheet_slack_url` (`sheet-slack`) |
   | `ical-sync` | `SHEET_CRON_SECRET`, `SHEET_HANDSHAKE_ICS`, `SHEET_ACADEMIC_ICS` | `sheet_ical_url` (`sheet-ical`) |
   | `weather` | `SHEET_CRON_SECRET` | `sheet_weather_url` (`sheet-weather`) |
   | `brightspace` | `SHEET_CRON_SECRET`, `SHEET_BRIGHTSPACE_ICS` | `sheet_brightspace_url` (`sheet-brightspace`) |
   | `campus` | `SHEET_CRON_SECRET` | `sheet_campus_url` (`sheet-campus`) |
   | `routine-fire` | `SHEET_CRON_SECRET`, `SHEET_ROUTINE_ID`, `SHEET_ROUTINE_TOKEN` | — |

   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are built in. The source secrets
   (`SHEET_SENDER_SALT`, `SHEET_GITHUB_TOKEN`, the three `SHEET_JIRA_*`, `SHEET_SLACK_TOKEN`,
   `SHEET_HANDSHAKE_ICS`, `SHEET_ACADEMIC_ICS`) are optional: without one, that sync records
   "not connected" and does nothing. `sheet-rollover` calls `nightly_roll()` in the database and
   has no URL.
7. **Vault URLs.** These are not secrets; `sheet_cron_secret` and the v3/v4 URLs are already
   there. Add each once its source can work, in this form:
   ```sql
   select vault.create_secret('<URL>/functions/v1/<function>', '<name>')
   where not exists (select 1 from vault.secrets where name = '<name>');
   ```
   - now: `sheet_weather_url`;
   - after the calendar is connected (Lisul's step 1): `sheet_busy_url`;
   - after `SHEET_SENDER_SALT` is set: `sheet_mail_url`;
   - after the source's secrets are set: `sheet_work_url`, `sheet_slack_url`, `sheet_ical_url`.

   Vault also holds `mail_refresh:<account>` and `calendar_refresh:<account>`, which
   `mail_account_save` and `calendar_account_save` write; never add or edit them by hand.
   Deleting a URL stops its job.
8. **/plan:** open the PR sheet-v5 → main with the commit as its head; **[Lisul]** merges it,
   and the push to main deploys GitHub Pages. After steps 4 to 6 only.
9. **The prompt:** `RemoteTrigger update` on the morning task with the text between the
   ```` ```text ```` fences in [sheet-morning-task.md](sheet-morning-task.md), pasted as-is.
   Change only the prompt: keep the schedule (daily 6:07 am America/New_York), exactly its two
   connectors (The Sheet planner, The Sheet mail) and the API trigger. Compare `RemoteTrigger
   get` with the saved copy.

### Lisul's one-time setup

1. **Calendar:** /plan → Settings → Calendar → Connect, signed in as his own Google account (the
   one in `settings.owner_email`); approve "See the availability on Google Calendars". It returns
   to `/plan/?calendar=connected`. Then `sheet_busy_url` goes into Vault.
2. **Replans:** the API trigger and `SHEET_ROUTINE_ID`, `SHEET_ROUTINE_TOKEN` are set already
   ([sheet-morning.md](sheet-morning.md), Setup step 5). Fire one probe
   (`SHEET_CRON_SECRET=… node tools/routine-probe.mjs --function`; `RemoteTrigger list_runs`
   shows one new run), then turn replans on in Settings.
3. **Mail sync:** set `SHEET_SENDER_SALT` to a long random string, never changed after (it would
   orphan every known-sender hash). Then `sheet_mail_url` goes into Vault.
4. **Sources** (each optional; a missing one shows "not connected"):
   - GitHub: a fine-grained token with read-only Pull requests, Issues and Metadata on his orgs,
     as `SHEET_GITHUB_TOKEN`; the orgs in Settings.
   - Jira: an API token (`read:jira-work`) as `SHEET_JIRA_TOKEN`, with `SHEET_JIRA_EMAIL` and
     `SHEET_JIRA_SITE` (`<name>.atlassian.net`).
   - Slack: a user token with only `search:read`, as `SHEET_SLACK_TOKEN`.
   - Handshake: the private calendar link as `SHEET_HANDSHAKE_ICS`; the SBU academic calendar
     link as `SHEET_ACADEMIC_ICS`.
   - Then `sheet_work_url`, `sheet_slack_url` and `sheet_ical_url` go into Vault.
5. **Settings:** the enrollment time, habits, triage rules, and the workload cap if 6 hours is
   wrong.

### Check it

- `bash tools/verify-sheet-v5.sh`, read-only. Every line should be ✓, with a ! for each source
  not connected yet, and no ✗. Run it again after 10 minutes and after the next :50, once the
  syncs have run. It doesn't reach the morning task: `RemoteTrigger get` should show it enabled,
  at 6:07 am, with its API trigger and only its two connectors.
- `bash tools/verify-sheet-v4.sh` now shows one ✗ by design: "apply_proposal is security
  invoker: no function", since V1 dropped that signature.
- After the next 6:07 am run, today's proposal is `rev 1`, `run_trigger morning`, with `blocks`
  filled.
- **[Lisul]** looks: the brief's weather and calendar lines; Approve all; a Finished? check at a
  nudged block's end with four answers; in /plan, Settings shows Calendar connected, "Busy times
  saved N min ago", the cap, pace per kind and each feed's status, and the banner shows
  "Revision 1".

### Rolling back

There is no down script, and V1 is one-way once a day has rev 2: roll forward with a fixed build.
A real revert deletes every `proposals` row with `rev > 1`, puts back `primary key (day)` and the
v4 `apply_proposal` from main's schema.sql, and redeploys v4 `planner-mcp` and `telegram` from
main; the added tables and columns can stay, since v4 ignores them. A new function comes out with
`$SB functions delete <name> --project-ref $REF`, a job stops when its Vault URL is deleted, and
Settings → Disconnect deletes the calendar grant and its Vault secret. The prompt goes back with
`RemoteTrigger update` from the saved copy.
