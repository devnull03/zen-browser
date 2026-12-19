// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Readers for the answers of Notion Calendar's web API, calendar-api.notion.so.
// The API has no public documentation, so every reader accepts the shapes the
// web client has been seen to get and skips anything it does not know.

/** The providers Notion Calendar connects, Notion's own included. */
export const PROVIDERS = ["google", "notion", "icloud", "outlook"];

const MAX_DEPTH = 8;

const MEETING_LINK =
  /https:\/\/(?:meet\.google\.com\/[\w-]+|(?:[\w-]+\.)?zoom\.us\/(?:j|my|w)\/[^\s"<>]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>]+|teams\.live\.com\/meet\/[^\s"<>]+|[\w-]+\.webex\.com\/[^\s"<>]+|whereby\.com\/[^\s"<>]+|app\.around\.co\/[^\s"<>]+|facetime\.apple\.com\/join[^\s"<>]+)/i;

/**
 * Calls `visit` on every object in a JSON answer, with the account and
 * provider of the nearest object above it that names them.
 *
 * @param {*} json
 * @param {(node: object, context: {accountId?: string, provider?: string,
 *   calendarId?: string}) => boolean | void} visit - Returning true stops
 *   the walk below that object.
 */
function walk(json, visit, context = {}, depth = 0) {
  if (!json || typeof json !== "object" || depth > MAX_DEPTH) {
    return;
  }
  if (Array.isArray(json)) {
    for (const entry of json) {
      walk(entry, visit, context, depth + 1);
    }
    return;
  }
  const inner = { ...context };
  for (const key of ["accountId", "provider", "calendarId"]) {
    if (typeof json[key] === "string" && json[key]) {
      inner[key] = json[key];
    }
  }
  // getUser names an account's provider in `providerName`.
  if (!json.provider && typeof json.providerName === "string") {
    inner.provider = json.providerName;
  }
  if (visit(json, inner)) {
    return;
  }
  for (const value of Object.values(json)) {
    walk(value, visit, inner, depth + 1);
  }
}

function providerOf(value) {
  const name = String(value ?? "").toLowerCase();
  if (name.includes("google") || name === "gcal") {
    return "google";
  }
  if (
    name.includes("outlook") ||
    name.includes("microsoft") ||
    name === "office365"
  ) {
    return "outlook";
  }
  if (name.includes("icloud") || name.includes("apple") || name === "caldav") {
    return "icloud";
  }
  if (name.includes("notion")) {
    return "notion";
  }
  return "";
}

/**
 * The calendar accounts linked in a getUser answer: Google, iCloud, Outlook
 * and Notion's own, in the order the sidebar lists them.
 *
 * @param {object} json
 * @returns {{accountId: string, provider: string, email: string}[]}
 */
export function accountsOf(json) {
  const accounts = [];
  const seen = new Set();
  walk(json, node => {
    const accountId = node.accountId ?? node.id;
    const provider = providerOf(
      node.provider ?? node.providerName ?? node.type ?? node.kind
    );
    const email = node.email ?? node.accountEmail ?? node.emailAddress ?? "";
    if (
      typeof accountId !== "string" ||
      !accountId ||
      !provider ||
      (!email && !("accountId" in node))
    ) {
      return false;
    }
    const key = `${provider}:${accountId}`;
    if (!seen.has(key)) {
      seen.add(key);
      accounts.push({ accountId, provider, email: String(email) });
    }
    return true;
  });
  return accounts;
}

/**
 * The calendars the sidebar shows, from a getCalendarLists answer. Hidden or
 * unchecked calendars are left out, so the preview matches the app.
 *
 * @param {object} json
 * @param {{accountId: string, provider: string}[]} [accounts] - Fills in
 *   the account of an answer that only names it in the request.
 * @returns {{accountId: string, provider: string, calendarId: string,
 *   title: string, color: string}[]}
 */
export function calendarsOf(json, accounts = []) {
  const calendars = [];
  const seen = new Set();
  const fallback = accounts.length === 1 ? accounts[0] : {};
  walk(json, (node, context) => {
    const calendarId =
      node.calendarId ?? (node.summary !== undefined ? node.id : undefined);
    if (typeof calendarId !== "string" || !calendarId) {
      return false;
    }
    const accountId = context.accountId ?? fallback.accountId;
    const provider = providerOf(context.provider) || fallback.provider;
    if (!accountId || !provider) {
      return true;
    }
    if (
      node.hidden === true ||
      node.selected === false ||
      node.deleted === true
    ) {
      return true;
    }
    const key = `${provider}:${accountId}:${calendarId}`;
    if (!seen.has(key)) {
      seen.add(key);
      calendars.push({
        accountId,
        provider,
        calendarId,
        title: String(node.summaryOverride ?? node.summary ?? ""),
        color: colorOf(node),
      });
    }
    return true;
  });
  return calendars;
}

function colorOf(node) {
  for (const value of [
    node.backgroundColor,
    node.colorHex,
    node.color,
    node.hexColor,
  ]) {
    if (typeof value === "string" && /^#[\da-f]{3,8}$/i.test(value)) {
      return value;
    }
  }
  return "";
}

/**
 * @param {object | string | number | undefined} part - Google's
 *   `{dateTime}` or `{date}`, an ISO string, or ms since the epoch.
 * @returns {{time: number, allDay: boolean} | null}
 */
function timeOf(part) {
  if (typeof part === "number") {
    return { time: part, allDay: false };
  }
  if (typeof part === "string") {
    const allDay = /^\d{4}-\d{2}-\d{2}$/.test(part);
    const time = new Date(allDay ? `${part}T00:00:00` : part).getTime();
    return Number.isNaN(time) ? null : { time, allDay };
  }
  if (part && typeof part === "object") {
    if (part.dateTime) {
      return timeOf(String(part.dateTime));
    }
    if (part.date) {
      return timeOf(String(part.date).slice(0, 10));
    }
    if (typeof part.timestamp === "number") {
      return { time: part.timestamp, allDay: false };
    }
  }
  return null;
}

/**
 * The video call to join, from whichever field the event's provider uses:
 * Google's conference data, Outlook's online meeting, or a link in the
 * location or description for iCloud and the rest.
 *
 * @param {object} event
 * @returns {string}
 */
export function meetingUrlOf(event) {
  const direct =
    event.hangoutLink ||
    event.conferenceData?.entryPoints?.find(
      point => point.entryPointType === "video"
    )?.uri ||
    event.onlineMeeting?.joinUrl ||
    event.onlineMeetingUrl ||
    event.conferenceUrl ||
    event.videoConferenceUrl;
  if (typeof direct === "string" && direct.startsWith("https://")) {
    return direct;
  }
  for (const text of [event.location, event.url, event.description]) {
    const match = typeof text === "string" && MEETING_LINK.exec(text);
    if (match) {
      return match[0].replace(/[).,;]+$/, "");
    }
  }
  return "";
}

function isEvent(node) {
  return (
    node.start !== undefined &&
    node.end !== undefined &&
    (typeof node.summary === "string" || typeof node.title === "string")
  );
}

/**
 * The events in a getEvents answer, from every account and calendar asked
 * for, as the panel's event items. An event that more than one connected
 * calendar holds, such as an invite on two accounts, is shown once.
 *
 * @param {object} json
 * @param {{accountId: string, provider: string, calendarId: string,
 *   color: string}[]} [calendars] - Gives each event its calendar's color.
 * @returns {object[]} Items sorted all-day first, then by start.
 */
export function parseEvents(json, calendars = []) {
  const colors = new Map(
    calendars.map(c => [`${c.accountId}:${c.calendarId}`, c.color])
  );
  const items = [];
  const seen = new Set();
  walk(json, (node, context) => {
    if (!isEvent(node)) {
      return false;
    }
    if (node.status === "cancelled" || node.deleted === true) {
      return true;
    }
    const title = String(node.summary ?? node.title ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const start = timeOf(node.start);
    const end = timeOf(node.end);
    if (!title || !start || !end) {
      return true;
    }
    const allDay = start.allDay || node.allDay === true;
    const key = `${node.iCalUID ?? node.icalUid ?? node.id}:${start.time}`;
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
    items.push({
      id: String(node.id ?? key),
      title,
      allDay,
      start: start.time,
      end: end.time,
      htmlLink: "",
      meetUrl: meetingUrlOf(node),
      location: String(node.location ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      color:
        colorOf(node) ||
        colors.get(`${context.accountId}:${context.calendarId}`) ||
        "",
      provider: providerOf(context.provider),
    });
    return true;
  });
  items.sort(
    (a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start
  );
  return items;
}

/**
 * The payload of a JWT, or null when the text is not one.
 *
 * @param {string} token
 * @returns {object | null}
 */
export function jwtPayload(token) {
  const part = /^eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]*$/.exec(token)?.[1];
  if (!part) {
    return null;
  }
  try {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(
      atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))
    );
  } catch {
    return null;
  }
}

/**
 * The first session JWT among stored values that is not about to expire.
 * The web client keeps its session token in the calendar origin's storage,
 * plain or inside a JSON value.
 *
 * @param {Iterable<string>} values
 * @param {number} [now]
 * @returns {{token: string, expires: number} | null}
 */
export function findSessionToken(values, now = Date.now()) {
  const candidates = [];
  const consider = text => {
    for (const match of String(text).matchAll(
      /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g
    )) {
      candidates.push(match[0].replace(/^Bearer\s+/i, ""));
    }
  };
  for (const value of values) {
    if (typeof value === "string") {
      consider(value);
    }
  }
  // The web client keeps a short-lived session token next to a long-lived
  // refresh token, which the API refuses. A token that says it is a session
  // wins; among the rest, the one that lasts longest.
  let best = null;
  for (const token of candidates) {
    const payload = jwtPayload(token);
    const expires = Number(payload?.exp) * 1000;
    const kind = String(payload?.type ?? payload?.token_use ?? "");
    if (!expires || expires - 60 * 1000 <= now || kind === "refresh") {
      continue;
    }
    const session = kind === "session";
    if (
      !best ||
      (session && !best.session) ||
      (session === best.session && expires > best.expires)
    ) {
      best = { token, expires, session };
    }
  }
  return best && { token: best.token, expires: best.expires };
}
