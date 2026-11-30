// The busy-sync Edge Function (docs/sheet-v5.md, "Edge Functions"): mirrors approved blocks to
// the "Time blocks" calendar (mirror, below) and saves Lisul's busy times
// from Google's free/busy data every 10 minutes (supabase/schema.sql, "sheet-busy"), whether or
// not /plan is open. It refreshes the calendar grant's token, posts freeBusyRequest to
// freebusy.query, and in one call (busy_sync_save) replaces the calendar busy rows from now to
// 7 days ahead with freeBusyRows, stamps busy_as_of and writes busyChange's row, if the time busy
// between now and today's shutdown line changed. Start and end
// only: free/busy carries no titles. src/sheet/freebusy.mjs, which the tests cover, decides all
// of it; this file does the calls and records the run in feed_state as 'freebusy'.
//
// Google's side: the token refresh (developers.google.com/identity/protocols/oauth2/web-server,
// "Refreshing an access token") and POST https://www.googleapis.com/calendar/v3/freeBusy
// (developers.google.com/workspace/calendar/api/v3/reference/freebusy/query).
//
// Deploy from the repo root:
//   npx supabase functions deploy busy-sync --use-api --no-verify-jwt
// --no-verify-jwt because the cron job has no Supabase sign-in; it proves itself with the shared
// secret below.
//
// Secrets: SHEET_CRON_SECRET, GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. The refresh token comes
// from Vault (calendar_refresh_token) and is never logged or written anywhere.
import { shutdownFor } from "../../../src/sheet/bedtime.mjs";
import { busyChange, freeBusyRequest, freeBusyRows } from "../../../src/sheet/freebusy.mjs";
import { addDays, localNow, zonedIso } from "../../../src/sheet/logic.mjs";
import { mailAdmin } from "../../../src/sheet/proposal.mjs";
import { db, env, feedFailed, saveFeedState, secretMatches } from "../_shared/server.ts";
import { googleToken, refusedWhy } from "../_shared/google.ts";
import { goneAlready, mirrorSteps } from "../../../src/sheet/block-mirror.mjs";
import { AHEAD_DAYS, containerEventBody, containerSteps } from "../../../src/sheet/containers.mjs";

const CRON_SECRET = env("SHEET_CRON_SECRET");
const SOURCE = "freebusy";
const FREEBUSY_URL = "https://www.googleapis.com/calendar/v3/freeBusy";
const MIRROR = "blocks"; // feed_state row of the block mirror, apart from the busy read's
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (!CRON_SECRET || !secretMatches(req.headers.get("x-sheet-cron") ?? "", CRON_SECRET)) {
    return new Response("forbidden", { status: 403 });
  }
  const now = new Date();
  const fetched_at = now.toISOString();
  let refresh: string | null = null;
  try {
    refresh = await db("rpc/calendar_refresh_token", { method: "POST", body: "{}" });
    // Nothing connected yet: nothing to do, and nothing has failed.
    if (!refresh) {
      await saveFeedState(SOURCE, { fetched_at, ok: null, error: "not connected", items: null });
      return Response.json({ ok: true, skipped: "not connected" });
    }
    const { token, settings, ...out } = await sync(refresh, now);
    // The block mirror runs on the same grant; its failure is its own feed row, not the busy read's.
    await mirror(token, settings, now);
    // A calendar Google wouldn't read raises the feed alert, though the rest were saved.
    const error = out.failed ? `${out.failed} calendar${out.failed === 1 ? "" : "s"} couldn't be read` : null;
    await saveFeedState(SOURCE, { fetched_at, ok: !error, error, items: out.items });
    // The grant works again, so an old refusal no longer applies.
    await db("calendar_account?last_error=not.is.null", { method: "PATCH", body: JSON.stringify({ last_error: null }) });
    return Response.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof Refused) {
      await db("calendar_account?id=eq.true", { method: "PATCH", body: JSON.stringify({ last_error: e.message }) }).catch(() => {});
    }
    return feedFailed(SOURCE, e, fetched_at, refresh ? [refresh] : []);
  }
});

// A refused token refresh: the grant is broken, and Reconnect in Settings fixes it.
class Refused extends Error {}

async function sync(refresh: string, now: Date) {
  const { ok, status, grant } = await googleToken({ refresh_token: refresh, grant_type: "refresh_token" });
  if (!ok) throw new Refused(refusedWhy(status, grant));

  const [settings] = await db("settings?select=*");
  const body = freeBusyRequest(settings, now);
  const res = await fetch(FREEBUSY_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${grant.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`freebusy: HTTP ${res.status}`);
  const { rows, failed } = freeBusyRows(await res.json(), now, settings.gcal_calendar_id ?? null);

  // What was saved before, and today's blocks, for the change row.
  const range = `starts_at=lt.${encodeURIComponent(body.timeMax)}&ends_at=gt.${encodeURIComponent(body.timeMin)}`;
  const before = await db(`busy?select=starts_at,ends_at&source=eq.calendar&${range}`);
  const blocks = await db(`blocks?select=starts_at,ends_at&ends_at=gt.${encodeURIComponent(body.timeMin)}` +
    `&starts_at=lt.${encodeURIComponent(new Date(+now + 2 * 86_400_000).toISOString())}`);
  // PostgREST hands timestamps back in its own format; freeBusyRows' are toISOString().
  const iso = (r: { starts_at: string; ends_at: string }) => ({ starts_at: new Date(r.starts_at).toISOString(), ends_at: new Date(r.ends_at).toISOString() });
  // The shutdown line ends the plan's window, as in the replan tick (bedtime.mjs, shutdownFor);
  // none of Oura's rows until its schema ran.
  const tz = settings.time_zone;
  const { day: today } = localNow(now, tz);
  const [[day = null], sleep, sleepTimes] = await Promise.all([
    db(`days?select=shutdown_at&day=eq.${today}`),
    db("sleep_nights?select=oura_id,day,type,bedtime_start,bedtime_end&order=bedtime_end").catch(() => []),
    db("sleep_times?select=day,start_offset,end_offset&order=day").catch(() => []),
  ]);
  const shutdown = shutdownFor(today, { line: day?.shutdown_at, settings, sleep, sleepTimes, tz });
  const change = busyChange(before.map(iso), rows, blocks, now, tz, shutdown);

  await db("rpc/busy_sync_save", {
    method: "POST",
    body: JSON.stringify({ from_at: body.timeMin, to_at: body.timeMax, rows, change }),
  });
  return { items: rows.length, failed: failed.length, change: change?.reason ?? null, token: grant.access_token as string, settings };
}

type Google = (path: string, method: string, body?: unknown) => Promise<Response>;

// The week ahead (docs/sheet-trident.md, src/sheet/containers.mjs): one event per container on
// each of the next 7 days, titled with the tasks horizon planning has for that day. Allocations
// go in by due date, as horizon planning orders them. None until the Trident schema has run.
async function mirrorContainers(google: Google, settings: Record<string, unknown>, now: Date) {
  const tz = settings.time_zone as string;
  const { day: today } = localNow(now, tz);
  const optional = (path: string) => db(path).catch((e) => (/PGRST205|42P01/.test(String(e?.message)) ? [] : Promise.reject(e)));
  const [containers, existing] = await Promise.all([
    optional("containers?select=id,name,days,starts,ends,kind,position&order=position"),
    optional("container_events?select=container_id,day,gcal_id,summary"),
  ]);
  if (!containers.length && !existing.length) return 0;
  const last = addDays(today, AHEAD_DAYS);
  const [alloc, todayBlocks] = await Promise.all([
    db(`horizon_alloc?select=task_id,day,minutes,over_min,tasks(title,public,due,est_min,tag,source)&day=gt.${today}&day=lte.${last}`),
    db(`blocks?select=id&proposed=is.false&task_id=not.is.null&starts_at=gte.${encodeURIComponent(zonedIso(today, 0, tz))}` +
      `&starts_at=lt.${encodeURIComponent(zonedIso(addDays(today, 1), 0, tz))}&limit=1`),
  ]);
  type Alloc = { task_id: string; day: string; minutes: number; over_min: number; tasks: { title: string; public: boolean; due: string | null; est_min: number | null; tag: string | null; source: string | null } | null };
  const rows = (alloc as Alloc[]).filter((a) => a.tasks)
    .sort((a, b) => String(a.tasks!.due).localeCompare(String(b.tasks!.due)) || a.task_id.localeCompare(b.task_id));
  const tasks = [...new Map(rows.map((a) => [a.task_id, { id: a.task_id, title: a.tasks!.title, public: a.tasks!.public, light: mailAdmin(a.tasks!) || (a.tasks!.est_min ?? 60) <= 30 }])).values()];
  let made = 0;
  for (const step of containerSteps({ containers, alloc: rows, tasks, existing, today, timeZone: tz, todayBlocked: todayBlocks.length > 0 })) {
    const key = `container_id=eq.${step.container_id}&day=eq.${step.day}`;
    if (step.kind === "create") {
      const res = await google("", "POST", containerEventBody(step));
      if (!res.ok) throw new Error(`events.insert: HTTP ${res.status}`);
      const { id } = await res.json();
      // An overlapping run may have made this day's row meanwhile, or the insert may fail: then
      // ours goes, so no event is left that no row tracks.
      const kept = await db("container_events", {
        method: "POST", body: JSON.stringify({ container_id: step.container_id, day: step.day, gcal_id: id, summary: step.summary }),
        headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      }).catch(async (e) => { await google(`/${id}`, "DELETE"); throw e; });
      if (kept.length) made++;
      else await google(`/${id}`, "DELETE");
    } else if (step.kind === "retitle") {
      const res = await google(`/${encodeURIComponent(step.gcal_id)}`, "PATCH", { summary: step.summary });
      if (goneAlready(res.status)) await db(`container_events?${key}`, { method: "DELETE" });
      else if (!res.ok) throw new Error(`events.patch: HTTP ${res.status}`);
      else await db(`container_events?${key}`, { method: "PATCH", body: JSON.stringify({ summary: step.summary }) });
    } else {
      if (step.kind === "delete") {
        const res = await google(`/${encodeURIComponent(step.gcal_id)}`, "DELETE");
        if (!res.ok && !goneAlready(res.status)) throw new Error(`events.delete: HTTP ${res.status}`);
      }
      await db(`container_events?${key}`, { method: "DELETE" });
    }
  }
  return made;
}

// The block mirror (src/sheet/block-mirror.mjs): applies gcal_pending, then gives each approved
// block with no event its event in the "Time blocks" calendar, so the plan is on his calendar
// whether or not /plan was opened. Until /plan has made that calendar (settings.gcal_calendar_id)
// there is nowhere to write, and nothing has failed. Events: developers.google.com/workspace/
// calendar/api/v3/reference/events (insert, patch, delete).
async function mirror(token: string, settings: Record<string, unknown>, now: Date) {
  const fetched_at = now.toISOString();
  const cal = settings.gcal_calendar_id as string | null;
  if (!cal) {
    await saveFeedState(MIRROR, { fetched_at, ok: null, error: "no Time blocks calendar yet", items: null });
    return;
  }
  try {
    const [pending, blocks] = await Promise.all([
      db("gcal_pending?select=gcal_id,ends_at"),
      db(`blocks?select=id,task_id,starts_at,ends_at,proposed,gcal_id,tasks(title,public)` +
        `&proposed=is.false&gcal_id=is.null&task_id=not.is.null&ends_at=gt.${encodeURIComponent(fetched_at)}&order=starts_at`),
    ]);
    const base = `${EVENTS_URL}/${encodeURIComponent(cal)}/events`;
    const google: Google = (path, method, body) => fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let made = 0;
    for (const step of mirrorSteps({ pending, blocks, now, settings })) {
      if (step.kind === "create") {
        const res = await google("", "POST", step.body);
        if (!res.ok) throw new Error(`events.insert: HTTP ${res.status}`);
        const { id } = await res.json();
        // Set only while it has none: /plan may have made one meanwhile, and then ours goes.
        const claimed = await db(`blocks?id=eq.${step.block_id}&gcal_id=is.null`, {
          method: "PATCH", body: JSON.stringify({ gcal_id: id }), headers: { Prefer: "return=representation" },
        });
        if (claimed.length) made++;
        else await google(`/${id}`, "DELETE");
        continue;
      }
      const res = await google(`/${encodeURIComponent(step.gcal_id)}`, step.kind === "patch" ? "PATCH" : "DELETE", step.body);
      if (!res.ok && !goneAlready(res.status)) throw new Error(`events.${step.kind}: HTTP ${res.status}`);
      await db(`gcal_pending?gcal_id=eq.${encodeURIComponent(step.gcal_id)}`, { method: "DELETE" });
    }
    made += await mirrorContainers(google, settings, now);
    await saveFeedState(MIRROR, { fetched_at, ok: true, error: null, items: made });
  } catch (e) {
    await feedFailed(MIRROR, e, fetched_at, [token]);
  }
}
