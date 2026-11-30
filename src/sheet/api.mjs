// The Sheet's network side: Supabase Auth and REST through plain fetch (no client library), and
// Google Calendar with the Google token Supabase hands back at sign-in (docs/sheet.md), then one
// from the server's calendar grant (gtoken.mjs, calendar-connect's /token).
import { SHEET } from "../site.mjs";
import { blockReminders } from "./logic.mjs";
import { blockEventBody } from "./block-mirror.mjs";
import { googleTokens } from "./gtoken.mjs";

export const configured = Boolean(SHEET.supabaseUrl && SHEET.anonKey);

const SCOPES = "https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.events.readonly";
// The top bar (src/components/Header.astro) reads this key too, to show the owner a Plan link.
const KEY = "sheet.session";
// The sign-in's Google token lasts an hour; treat it as stale a few minutes early.
const GOOGLE_TTL = 55 * 60 * 1000;

// --- Session -----------------------------------------------------------------------------

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const save = (s) => { try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch {} };

export const signIn = () => signInTo("/plan/");

// Google sign-in that comes back to `path` on this site (the OAuth consent page uses it).
export function signInTo(path) {
  const q = new URLSearchParams({ provider: "google", redirect_to: `${location.origin}${path}`, scopes: SCOPES });
  location.assign(`${SHEET.supabaseUrl}/auth/v1/authorize?${q}`);
}

export function signOut() { save(null); }

// After the Google redirect the tokens arrive in the URL fragment; keep them and clean the URL.
export function takeRedirect() {
  if (!location.hash.includes("access_token=")) return;
  const h = new URLSearchParams(location.hash.slice(1));
  const now = Date.now();
  save({
    access_token: h.get("access_token"),
    refresh_token: h.get("refresh_token"),
    expires_at: now + Number(h.get("expires_in") ?? 3600) * 1000,
    provider_token: h.get("provider_token"),
    provider_expires_at: h.get("provider_token") ? now + GOOGLE_TTL : 0,
  });
  history.replaceState(null, "", location.pathname);
}

async function session() {
  const s = read();
  if (!s) return null;
  if (Date.now() < s.expires_at - 60_000) return s;
  const res = await fetch(`${SHEET.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: SHEET.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: s.refresh_token }),
  });
  if (!res.ok) { save(null); return null; }
  const t = await res.json();
  // Read again: a Google token saved while this refresh was out must not be lost.
  const next = { ...read(), access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000 };
  save(next);
  return next;
}

export const signedIn = async () => Boolean(await session());
// Who is signed in: the access token's subject (a JWT's `sub`), or null when it can't be read.
// The stored week (snapshot.mjs) is kept per user with it.
export function userId() {
  try {
    const part = read()?.access_token?.split(".")[1];
    if (!part) return null;
    const sub = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="))).sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch { return null; }
}
// The signed-in user's Supabase access token, refreshed when stale; null when signed out. Pages
// the browser opens itself (mail-connect/start) and the OAuth consent page use it.
export const accessToken = async () => (await session())?.access_token ?? null;

// Google's token: the sign-in's for its hour, then calendar-connect's /token, which refreshes the
// server's calendar grant (Supabase never refreshes the sign-in's). The function checks the
// session token, sent in a header; it answers { access_token, expires_in } or { error }.
async function serverToken() {
  const token = await accessToken();
  if (!token) return { error: "signed-out" };
  try {
    const res = await fetch(`${SHEET.supabaseUrl}/functions/v1/calendar-connect/token`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    return await res.json();
  } catch { return { error: "failed" }; }
}
const tokens = googleTokens({ read, save, fetchToken: serverToken });
// Settings, Calendar: whether the server grant can give /plan a token ("ok"), or why not.
export const calendarGrantStatus = async () => { const out = await serverToken(); return out.access_token ? "ok" : out.error ?? "failed"; };
// A Google token is live now. Call ensureGoogle first where it may have run out (each load does).
export const googleReady = () => tokens.ready();
// Gets a token if there is none: true when /plan can call Google.
export const ensureGoogle = async () => Boolean(await tokens.token());
// Why the server gave no token ("needs-scopes", "not-connected", …), "ok", or null before asking.
export const googleStatus = () => tokens.status();

// --- Supabase REST -----------------------------------------------------------------------

export class SheetError extends Error {}

export async function rest(path, { method = "GET", body, prefer, anon = false } = {}) {
  const s = anon ? null : await session();
  const res = await fetch(`${SHEET.supabaseUrl}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SHEET.anonKey,
      // Visitors send only the project key, which works for both legacy anon keys and the
      // newer publishable keys (those cannot be sent as a Bearer token).
      ...(s ? { authorization: `Bearer ${s.access_token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...(prefer ? { prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new SheetError(`${method} ${path.split("?")[0]}: ${res.status}`);
  if (!anon && stampsEdit(method, path)) stampEdit();
  // Writes without return=representation answer 201 or 204 with an empty body.
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// v5 R1 (docs/sheet-v5.md, "/plan"): a write to tasks or blocks (a × on a proposed block too)
// stamps settings.plan_edited_at, at most once a minute, so no replan starts while he edits.
const EDIT_STAMP_MS = 60_000;
let editStampedAt = 0;
export const stampsEdit = (method, path) => method !== "GET" && /^(tasks|blocks|rpc\/turn_down)(\?|$)/.test(path);
function stampEdit() {
  if (Date.now() - editStampedAt < EDIT_STAMP_MS) return;
  editStampedAt = Date.now();
  rest("settings?id=eq.true", { method: "PATCH", body: { plan_edited_at: new Date(editStampedAt).toISOString() } })
    .catch(() => { editStampedAt = 0; });
}

// Public views, readable by anyone.
export const publicWeek = (from, to) => rest(`public_week?day=gte.${from}&day=lte.${to}&order=day,position`, { anon: true });
export const publicDays = (from, to) => rest(`public_days?day=gte.${from}&day=lte.${to}`, { anon: true });
export const publicNow = async () => (await rest("public_now", { anon: true }))[0] ?? null;

// Owner tables.
export const listTasks = (from, to) => rest(`tasks?or=(day.is.null,and(day.gte.${from},day.lte.${to}))&order=position`);
// v5 H1: a habit block brings its habit's name (an embedded many-to-one row,
// https://docs.postgrest.org/en/stable/references/api/resource_embedding.html).
export const listBlocks = (from, to) => rest(`blocks?select=*,habit:habits(name)&starts_at=gte.${from}&starts_at=lt.${to}&order=starts_at`);
// The approved blocks with a Google event that start at or after `from`.
export const eventBlocksFrom = (from) => rest(`blocks?starts_at=gte.${from}&proposed=is.false&gcal_id=not.is.null`);
// Approved blocks with no Google event that end after `from`, with their task's title and
// visibility (an embedded many-to-one row,
// https://docs.postgrest.org/en/stable/references/api/resource_embedding.html).
export const eventlessBlocks = (from) => rest(`blocks?select=*,tasks(title,public)&proposed=is.false&gcal_id=is.null&ends_at=gt.${from}&order=starts_at`);
// Sets a block's gcal_id only while it has none; the saved row, or undefined when another tab or
// device got there first.
export const claimEvent = async (id, gcal_id) => one(await rest(`blocks?id=eq.${id}&gcal_id=is.null`, { method: "PATCH", body: { gcal_id }, prefer: "return=representation" }));
export const listDays = (from, to) => rest(`days?day=gte.${from}&day=lte.${to}`);
export const parkedOn = (day) => rest(`tasks?select=id&parked_on=eq.${day}`);
export const settings = async () => (await rest("settings"))[0] ?? null;

const one = (rows) => rows[0];
export const insertTask = async (task) => one(await rest("tasks", { method: "POST", body: task, prefer: "return=representation" }));
export const updateTask = async (id, patch) => one(await rest(`tasks?id=eq.${id}`, { method: "PATCH", body: patch, prefer: "return=representation" }));
export const deleteTask = (id) => rest(`tasks?id=eq.${id}`, { method: "DELETE" });
export const insertBlock = async (block) => one(await rest("blocks", { method: "POST", body: block, prefer: "return=representation" }));
export const updateBlock = async (id, patch) => one(await rest(`blocks?id=eq.${id}`, { method: "PATCH", body: patch, prefer: "return=representation" }));
export const deleteBlock = (id) => rest(`blocks?id=eq.${id}`, { method: "DELETE" });
export const upsertDay = (day, patch) => rest("days", { method: "POST", body: { day, ...patch }, prefer: "resolution=merge-duplicates" });
// A save also updates the row the Google calls below read, so a switch takes effect at once.
export async function saveSettings(patch) {
  await rest("settings?id=eq.true", { method: "PATCH", body: patch });
  if (settingsRow) Object.assign(settingsRow, patch);
}
export const shutDown = (d, reflection) => rest("rpc/shut_down", { method: "POST", body: { d, reflection } });
// Google edits a Telegram tap left for the browser (supabase/schema.sql, gcal_pending).
export const listGcalPending = () => rest("gcal_pending");
export const clearGcalPending = (gcalId) => rest(`gcal_pending?gcal_id=eq.${encodeURIComponent(gcalId)}`, { method: "DELETE" });

// Mail accounts (docs/sheet-sources.md): the browser lists and removes them; connecting goes
// through the mail-connect Edge Function. Deleting a row deletes its Vault secret (a trigger).
export const listMailAccounts = () => rest("mail_accounts?select=id,email,label,last_error&order=connected_at");
export const deleteMailAccount = (id) => rest(`mail_accounts?id=eq.${id}`, { method: "DELETE" });

// The calendar free/busy account (docs/sheet-v5.md): one row or none, read and deleted here;
// connecting goes through calendar-connect. Deleting it deletes its Vault secret (a trigger).
export const calendarAccount = async () => (await rest("calendar_account?select=email,connected_at,last_error"))[0] ?? null;
export const deleteCalendarAccount = () => rest("calendar_account?id=eq.true", { method: "DELETE" });

// Oura (docs/sheet-v5.md, "Oura"): the grant's row and the sleep periods oura-sync keeps, read
// here; connecting goes through oura-connect. Deleting the row deletes its tokens and every sleep
// row (a trigger). Before the Oura schema has run, there is no row and no sleep.
export const ouraAccount = async () => (await rest("oura_account?select=connected_at,synced_at,last_error,workouts_ok").catch(() => []))[0] ?? null;
export const deleteOuraAccount = () => rest("oura_account?id=eq.true", { method: "DELETE" });
export const listSleep = () => rest("sleep_nights?select=oura_id,day,type,bedtime_start,bedtime_end&order=bedtime_end").catch(() => []);
// A week's Oura day numbers for /plan's chips, and the 6 days before it for the sparklines.
export const listSleepDays = (from, to) => rest(`sleep_days?select=*&day=gte.${from}&day=lte.${to}&order=day`).catch(() => []);
// The ring's strength and generic workouts (oura-sync), for the gym page's "Ring: 1h 12m".
export const listRingWorkouts = (from) => rest(`ring_workouts?select=day,starts_at,ends_at,activity&day=gte.${from}&order=starts_at`).catch(() => []);
// Wind-down: Oura's bedtime windows, for tonight's bedtime without a target.
export const listSleepTimes = () => rest("sleep_times?select=day,start_offset,end_offset&order=day").catch(() => []);
// Hevy (docs/sheet-hevy.md): the account row's times and error, never the key. Saving the key
// goes through hevy_key_save, which puts it in Vault and returns nothing. Deleting the row deletes
// the key and every synced workout (a trigger). Before the Hevy schema has run, there is no row.
export const hevyAccount = async () => (await rest("hevy_account?select=connected_at,synced_at,last_error,weight_unit").catch(() => []))[0] ?? null;
export const saveHevyKey = (key) => rest("rpc/hevy_key_save", { method: "POST", body: { key } });
export const disconnectHevy = () => rest("hevy_account?id=eq.true", { method: "DELETE" });

// The morning plan (docs/sheet-morning.md, "/plan"): Needs you rows not done, marking one done,
// and a day's proposal with the campus events it picked. Needs you is mail and Jira only: Slack
// rows, from before Slack stopped feeding it, never show.
export const listNeeds = () => rest("needs_you?done=is.false&source=in.(mail,jira)&order=created_at");
// v5 M1: the threads he's awaiting a reply on, which the mail sync keeps (read only).
export const listAwaiting = () => rest("reply_state?select=account,thread_id,who,since&state=eq.awaiting&order=since");
export const setNeedDone = (id, done) => rest(`needs_you?id=eq.${id}`, { method: "PATCH", body: { done } });
// v5: a day's newest revision, and turning a proposed block's task down for the day.
export const proposalOn = async (day) => (await rest(`proposals?day=eq.${day}&select=day,rev,status,note,picks,couldnt_fit,suggested&order=rev.desc&limit=1`))[0] ?? null;
// Approve all on a pending revision, as Telegram's: its blocks approved, its suggested tasks made.
export const approveProposal = (d, rev) => rest("rpc/approve_proposal", { method: "POST", body: { d, rev } });
export const turnDown = (d, task) => rest("rpc/turn_down", { method: "POST", body: { d, task } });
// uids are quoted, so commas and parentheses in one stay inside it
// (https://docs.postgrest.org/en/stable/references/api/url_grammar.html#reserved-characters).
export const campusByUid = (uids) => (uids.length
  ? rest(`campus_events?select=uid,title,starts_at,rsvp_count&uid=in.(${uids.map((u) => encodeURIComponent(`"${String(u).replace(/["\\]/g, "\\$&")}"`)).join(",")})`)
  : Promise.resolve([]));

// Feeds status (docs/sheet-sources.md): one feed_state row per feed, written by the brightspace
// and campus functions after each fetch. Read-only here.
export const listFeedState = () => rest("feed_state?select=source,fetched_at,ok,error,items&order=source");

// v5 P1, pace (docs/sheet-v5.md): the actuals rows Telegram's Finished answer wrote. Read-only here.
// Horizon planning (docs/sheet-horizon.md): the minutes from `from` on, with each task's title,
// and every task's state. None until the horizon schema has run.
export const listHorizon = (from) => rest(`horizon_alloc?select=task_id,day,minutes,over_min,task:tasks(title)&day=gte.${from}&order=day`).catch(() => []);
export const listHorizonStates = () => rest("horizon_state?select=task_id,state,slack_min,short_min,remaining_min,finish_day").catch(() => []);
// Newest first and capped below Supabase's 1000-row response limit, so the newest rows (the only
// ones pace's windows and estimate learning read) are never the ones cut. Callers sort by `at`.
export const listActuals = () => rest("actuals?select=at,kind,est_min,minutes&order=at.desc&limit=1000");
// Progress (docs/sheet.md): the focus minutes logged on `day`. None before the table exists.
export const listActualsOn = (day) => rest(`actuals?select=day,minutes&day=eq.${day}`).catch(() => []);

// v5 H1, habits (Settings).
export const listHabits = () => rest("habits?select=id,name,days,ideal,minutes,flex_min,defence,position,created_at&order=position,created_at");
export const insertHabit = async (habit) => one(await rest("habits", { method: "POST", body: habit, prefer: "return=representation" }));
export const deleteHabit = (id) => rest(`habits?id=eq.${id}`, { method: "DELETE" });
// Trident (docs/sheet-trident.md): the ideal week's containers, the day's quests, year marks.
export const listContainers = () => rest("containers?select=id,name,days,starts,ends,kind,position&order=position,created_at");
export const insertContainer = async (c) => one(await rest("containers", { method: "POST", body: c, prefer: "return=representation" }));
export const deleteContainer = (id) => rest(`containers?id=eq.${id}`, { method: "DELETE" });
export const listQuests = (from, to) => rest(`quests?select=day,area,task_id&day=gte.${from}&day=lte.${to}`);
export const insertQuest = (q) => rest("quests", { method: "POST", body: q, prefer: "resolution=merge-duplicates" });
export const deleteQuest = (day, area) => rest(`quests?day=eq.${day}&area=eq.${area}`, { method: "DELETE" });
export const listYearMarks = (from, to) => rest(`year_marks?select=id,from_day,to_day,label&to_day=gte.${from}&from_day=lte.${to}&order=from_day`);
export const insertYearMark = async (m) => one(await rest("year_marks", { method: "POST", body: m, prefer: "return=representation" }));
export const deleteYearMark = (id) => rest(`year_marks?id=eq.${id}`, { method: "DELETE" });
export const listDueTasks = (from, to) => rest(`tasks?select=id,title,due,done,public&due=gte.${from}&due=lte.${to}`);
export const listAcademic = (from, to) => rest(`academic_days?select=day,entries&day=gte.${from}&day=lte.${to}`);
// Habits as rates (docs/sheet-habits.md): the days each habit was ticked, from `from` on.
export const listHabitDone = (from) => rest(`habit_done?select=habit_id,day&day=gte.${from}`);
export const markHabitDone = (habitId, day) => rest("habit_done?on_conflict=habit_id,day", { method: "POST", body: { habit_id: habitId, day }, prefer: "resolution=ignore-duplicates,return=minimal" });
export const unmarkHabitDone = (habitId, day) => rest(`habit_done?habit_id=eq.${habitId}&day=eq.${day}`, { method: "DELETE" });

// v5 L1, learning from his taps (docs/sheet-v5.md): Done and Not needed on a Needs you row
// (Not needed is done as well; Undo clears both), the append-only feedback log, and the triage
// rules, which only /plan writes. Patterns are lowercased, as the table's check wants.
export const setNeedState = (id, done, not_needed) => rest(`needs_you?id=eq.${id}`, { method: "PATCH", body: { done, not_needed } });
export const logFeedback = (row) => rest("feedback", { method: "POST", body: row, prefer: "return=minimal" });
export const listNeedsFeedback = () => rest("feedback?select=at,item,action,ref&item=eq.needs_you&order=at");
export const listTriageRules = () => rest("triage_rules?select=id,match,pattern,action,label&order=created_at");
// A sender rule (fix) matches a sender hash, labelled with the sender's display name.
export const addTriageRule = (match, pattern, action, label = null) => rest("triage_rules", { method: "POST", body: { match, pattern: pattern.trim().toLowerCase(), action, ...(label ? { label } : {}) } });
// The display names Needs you rows carry for sender hashes (fix: the offers name a sender, never
// an address). Hashes are hex, so they go into in.() as they are.
export const senderNames = async (hashes) => (hashes.length
  ? new Map((await rest(`needs_you?select=sender_hash,sender&sender_hash=in.(${hashes.filter((h) => /^[0-9a-f]{64}$/.test(h)).join(",")})&order=created_at.desc`)).map((r) => [r.sender_hash, r.sender]).reverse())
  : new Map());
export const deleteTriageRule = (id) => rest(`triage_rules?id=eq.${id}`, { method: "DELETE" });

// Busy times (docs/sheet-morning.md, "/plan"): the calendar rows overlapping [from, to) are
// replaced by `rows`; Handshake's (source 'handshake', docs/sheet-v5.md) are left alone, and the
// inserts take the default source, 'calendar'. The insert ignores rows already there, so two tabs
// saving at once (or the server's busy-sync) don't fail on the primary key (https://docs.postgrest.org/en/stable/references/api/tables_views.html#upsert).
export async function replaceBusy(fromIso, toIso, rows) {
  await rest(`busy?source=eq.calendar&starts_at=lt.${encodeURIComponent(toIso)}&ends_at=gt.${encodeURIComponent(fromIso)}`, { method: "DELETE" });
  if (rows.length) await rest("busy", { method: "POST", body: rows, prefer: "resolution=ignore-duplicates" });
}

// --- Google Calendar ---------------------------------------------------------------------

const GCAL = "https://www.googleapis.com/calendar/v3";

// A 401 gets one fresh token and one retry (gtoken.mjs); only then is Google signed out.
async function google(path, { method = "GET", body } = {}) {
  const res = await tokens.call((token) => fetch(`${GCAL}/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }));
  if (!res || res.status === 401) throw new SheetError("google: signed out");
  if (!res.ok && res.status !== 404 && res.status !== 410) throw new SheetError(`google ${method}: ${res.status}`);
  return res.status === 204 || method === "DELETE" ? null : res.json();
}

// His events between two instants, from his main calendar and any extra calendars he added.
// Only his browser reads them; they are never saved, except as busy times (start and end only,
// busy-sync.mjs). An extra calendar that fails is skipped.
// "busy" is false for events Google marks as free; those don't take time from the day.
// "calendar" is the ID it was read from ("primary" for his main one), and "id" Google's event ID
// (with calendar, an event to-do's key).
export async function calendarEvents(fromIso, toIso, extra = []) {
  const q = new URLSearchParams({ timeMin: fromIso, timeMax: toIso, singleEvents: "true", orderBy: "startTime" });
  const lists = await Promise.all(["primary", ...extra].map(async (id) => {
    try { return ((await google(`calendars/${encodeURIComponent(id)}/events?${q}`)).items ?? []).map((e) => ({ ...e, calendar: id })); }
    catch (e) { if (id === "primary") throw e; console.error(e); return []; }
  }));
  // The same event can sit on two calendars he reads; show it once.
  const seen = new Set();
  return lists.flat().filter((e) => {
    const key = `${e.iCalUID}|${e.start?.dateTime ?? e.start?.date}`;
    if (e.status === "cancelled" || !e.start || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((e) => ({
    title: e.summary ?? "Busy",
    allDay: !e.start.dateTime,
    busy: e.transparency !== "transparent",
    starts_at: e.start.dateTime ?? e.start.date,
    ends_at: e.end.dateTime ?? e.end.date,
    link: e.htmlLink ?? null,
    calendar: e.calendar,
    id: e.id,
  }));
}

// The settings row, read once; saveSettings keeps it current.
let settingsRow;
// The "Time blocks" calendar, created on first use and remembered in settings.
let calendarId = null;
const settingsOnce = async () => (settingsRow ??= await settings());
async function blocksCalendar() {
  if (calendarId) return calendarId;
  calendarId = (await settingsOnce())?.gcal_calendar_id ?? null;
  if (calendarId) return calendarId;
  const cal = await google("calendars", { method: "POST", body: { summary: "Time blocks", timeZone: SHEET.timeZone } });
  calendarId = cal.id;
  await saveSettings({ gcal_calendar_id: calendarId });
  return calendarId;
}

// A private task's block is titled "Busy" in Google. It has no alerts while Telegram nudges him.
// busy-sync makes the same event while the page is closed (block-mirror.mjs).
export async function createEvent(title, isPublic, starts_at, ends_at) {
  const cal = await blocksCalendar();
  const body = blockEventBody(title, isPublic, starts_at, ends_at, await settingsOnce());
  const ev = await google(`calendars/${encodeURIComponent(cal)}/events`, { method: "POST", body });
  return ev.id;
}

// A message's event (docs/sheet-messages.md) in the same calendar, unlike a block: it keeps its
// title, with visibility "private" so only the owner sees it and anyone else sees only busy, and
// keeps Google's default alerts, since Telegram nudges only blocks. visibility and reminders are
// the event resource's own fields (developers.google.com/workspace/calendar/api/v3/reference/events).
export const messageEventBody = (title, starts_at, ends_at) => ({
  summary: title, visibility: "private", ...eventTimes(starts_at, ends_at), reminders: { useDefault: true },
});
export async function createMessageEvent(title, starts_at, ends_at) {
  const cal = await blocksCalendar();
  const ev = await google(`calendars/${encodeURIComponent(cal)}/events`, { method: "POST", body: messageEventBody(title, starts_at, ends_at) });
  return ev.id;
}

export async function patchEvent(id, patch) {
  await google(`calendars/${encodeURIComponent(await blocksCalendar())}/events/${id}`, { method: "PATCH", body: patch });
}

export async function deleteEvent(id) {
  await google(`calendars/${encodeURIComponent(await blocksCalendar())}/events/${id}`, { method: "DELETE" });
}

// An event's times; a null start leaves the start as it is.
export const eventTimes = (starts_at, ends_at) => ({ ...(starts_at && { start: { dateTime: starts_at } }), end: { dateTime: ends_at } });
export const eventTitle = (title, isPublic) => ({ summary: isPublic ? title : "Busy" });
export const eventReminders = (settings) => ({ reminders: blockReminders(settings) });

// --- Campus events (docs/sheet-sources.md) -----------------------------------------------

// SB Engaged events starting in [from, to), read once per week on screen. Until the campus feed's
// table exists PostgREST answers 404 (code PGRST205, "table not found";
// https://docs.postgrest.org/en/stable/references/errors.html), which reads as no events.
export async function listCampus(fromIso, toIso) {
  try {
    return await rest(`campus_events?select=uid,title,starts_at,ends_at,all_day,group_name,event_type,tags,url,rsvp_count&starts_at=gte.${fromIso}&starts_at=lt.${toIso}&order=starts_at`);
  } catch (e) {
    if (/: 404$/.test(e.message)) return [];
    throw e;
  }
}

// --- Messages to Claude (docs/sheet-messages.md) -------------------------------------------

// Send one message through the message Edge Function, which checks the sign-in token, saves it and
// fires the morning task: { id, at, status, fired, why? }, or a throw. The token goes in a header.
export async function sendMessage(text) {
  const token = await accessToken();
  if (!token) throw new SheetError("message: signed out");
  const res = await fetch(`${SHEET.supabaseUrl}/functions/v1/message`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.id) throw new SheetError(`message: ${res.status} ${out.error ?? ""}`.trim());
  return out;
}
const MESSAGE_COLUMNS = "id,at,text,status,reply,tasks_added,tasks,events,created_in_calendar,fired_at,steps,session_url,answered_at";
export const getMessage = async (id) => (await rest(`messages?select=${MESSAGE_COLUMNS}&id=eq.${id}`))[0] ?? null;
// The newest 10 messages, newest first, for /plan's Recent list. 404 (no table yet) reads as none.
export const recentMessages = () => rest(`messages?select=${MESSAGE_COLUMNS}&order=at.desc&limit=10`)
  .catch((e) => { if (/: 404$/.test(e.message)) return []; throw e; });
// Undo one item a message added (supabase/schema.sql): the item with its kind, or null.
export const undoMessageItem = (m, item) => rest("rpc/undo_message_item", { method: "POST", body: { m, item } });
// Record the Google event made for a message's event, so its Undo can delete it.
export const messageEventCreated = (m, item, gcal) => rest("rpc/message_event_created", { method: "POST", body: { m, item, gcal } });
// Answered messages whose events aren't in Google Calendar yet. Until the table exists PostgREST
// answers 404, which reads as none.
export const uncreatedMessages = () => rest(`messages?select=${MESSAGE_COLUMNS}&status=eq.done&created_in_calendar=is.false&order=at`)
  .catch((e) => { if (/: 404$/.test(e.message)) return []; throw e; });
// Claim a message's events before creating them, so two tabs never create them twice: true when
// this call flipped created_in_calendar. unclaimEvents puts it back after a failed create.
export const claimEvents = async (id) => (await rest(`messages?id=eq.${id}&created_in_calendar=is.false`, { method: "PATCH", body: { created_in_calendar: true }, prefer: "return=representation" })).length > 0;
export const unclaimEvents = (id) => rest(`messages?id=eq.${id}`, { method: "PATCH", body: { created_in_calendar: false } });

// --- Event to-dos (docs/sheet-v5.md, "Event to-dos") ---------------------------------------

// The event to-dos of days from..to: done, hidden and Claude's concise title, by event key. Until
// the table exists PostgREST answers 404, which reads as none.
export const listEventTodos = (from, to) => rest(`event_todos?select=cal_event_key,title_ai,done,hidden&day=gte.${from}&day=lte.${to}`)
  .catch((e) => { if (/: 404$/.test(e.message)) return []; throw e; });
// Checking an event off or hiding it: an upsert by key that writes only the fields given, so
// Claude's title stays (https://docs.postgrest.org/en/stable/references/api/tables_views.html#upsert).
export const saveEventTodo = (row) => rest("event_todos?on_conflict=cal_event_key", { method: "POST", body: row, prefer: "resolution=merge-duplicates,return=minimal" });

// --- Focus mode (docs/sheet-focus.md) -------------------------------------------------------

// Done's minutes into actuals: true when recorded, false when the task is done or Telegram's
// Finished? already counted it (supabase/schema.sql, record_focus).
export const recordFocus = (row) => rest("rpc/record_focus", { method: "POST", body: row });
// focus_log (focus-notes.mjs): a row whose id is already there is skipped, so a retry is safe.
export const logFocus = (row) => rest("focus_log?on_conflict=id", { method: "POST", body: row, prefer: "resolution=ignore-duplicates,return=minimal" });
// Its rows from `since` on, newest first and capped below Supabase's 1000-row response limit
// (progressByTask sorts them). Until the table exists PostgREST answers 404: none.
export const listFocusLog = (since) => rest(`focus_log?select=id,task_id,at,day,minutes,note,done,closes&at=gte.${since}&order=at.desc&limit=1000`)
  .catch((e) => { if (/: 404$/.test(e.message)) return []; throw e; });

// --- Projects (docs/sheet-projects.md) -------------------------------------------------------
// Open projects, soonest due first, and the steps (tasks) of the given projects in order. A
// missing table (the schema not run yet) reads as none.
export const listProjects = () => rest("projects?select=id,title,due,est_min,done&done=is.false&order=due,created_at").catch(() => []);
export const listSteps = (ids) => (ids.length ? rest(`tasks?project_id=in.(${ids.join(",")})&order=step`).catch(() => []) : Promise.resolve([]));
