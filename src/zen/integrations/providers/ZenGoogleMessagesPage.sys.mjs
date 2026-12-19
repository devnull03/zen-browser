// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Reads the conversation list of a loaded Google Messages for web page.
// Messages for web keeps its texts end-to-end encrypted between the phone
// and the paired page, so the page itself is the only place to read them.
// The markup is not an API: every reader tries the selectors the app has
// used and gives up quietly on what it does not find.

const CONVERSATION_LINK = /\/web\/conversations\/([^/?#]+)/;

const ITEM_SELECTORS = [
  "mws-conversation-list-item",
  "[data-e2e-conversation]",
];

const NAME_SELECTORS = [
  "[data-e2e-conversation-name]",
  ".name",
  "h2",
  "h3",
  "[class*='name']",
];

const SNIPPET_SELECTORS = [
  "[data-e2e-conversation-snippet]",
  "mws-conversation-snippet",
  ".snippet-text",
  "[class*='snippet']",
];

const TIME_SELECTORS = [
  "mws-relative-timestamp",
  "[data-e2e-conversation-timestamp]",
  "time",
  "[class*='timestamp']",
];

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

function textIn(root, selectors) {
  for (const selector of selectors) {
    const text = root.querySelector(selector)?.textContent;
    const clean = text?.replace(/\s+/g, " ").trim();
    if (clean) {
      return clean;
    }
  }
  return "";
}

/**
 * When a conversation's last message came, from the list's short labels:
 * "Now", "5 min", "2 hr", "10:24 PM", "Yesterday", "Mon", "Dec 3", or a
 * full date.
 *
 * @param {string} label
 * @param {number} [now]
 * @returns {number} Ms since the epoch, or 0 when the label is not one of
 *   these.
 */
export function timeOfLabel(label, now = Date.now()) {
  const text = String(label ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!text) {
    return 0;
  }
  if (/^(just )?now$/.test(text)) {
    return now;
  }
  let match = /^(\d+)\s*(m|min|mins|minutes?)$/.exec(text);
  if (match) {
    return now - Number(match[1]) * 60000;
  }
  match = /^(\d+)\s*(h|hr|hrs|hours?)$/.exec(text);
  if (match) {
    return now - Number(match[1]) * 3600000;
  }
  match = /^(\d{1,2}):(\d{2})\s*([ap])\.?m?\.?$|^(\d{1,2}):(\d{2})$/.exec(text);
  if (match) {
    let hours = Number(match[1] ?? match[4]);
    const minutes = Number(match[2] ?? match[5]);
    if (match[3] === "p" && hours < 12) {
      hours += 12;
    } else if (match[3] === "a" && hours === 12) {
      hours = 0;
    }
    const date = new Date(now);
    date.setHours(hours, minutes, 0, 0);
    if (date.getTime() > now + 60000) {
      date.setDate(date.getDate() - 1);
    }
    return date.getTime();
  }
  const noon = days => {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    date.setHours(12, 0, 0, 0);
    return Math.min(date.getTime(), now);
  };
  if (text === "yesterday") {
    return noon(1);
  }
  const weekday = WEEKDAYS.indexOf(text.slice(0, 3));
  if (weekday !== -1 && /^[a-z]+\.?$/.test(text)) {
    const back = (new Date(now).getDay() - weekday + 7) % 7 || 7;
    return noon(back);
  }
  match = /^([a-z]{3})[a-z]*\.? (\d{1,2})(?:,? (\d{4}))?$/.exec(text);
  if (match && MONTHS.includes(match[1])) {
    const date = new Date(now);
    const year = match[3] ? Number(match[3]) : date.getFullYear();
    const at = new Date(year, MONTHS.indexOf(match[1]), Number(match[2]), 12);
    if (!match[3] && at.getTime() > now) {
      at.setFullYear(year - 1);
    }
    return at.getTime();
  }
  const parsed = Date.parse(label);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function isUnread(item, link) {
  for (const node of [item, link]) {
    if (!node) {
      continue;
    }
    if (
      node.getAttribute("data-e2e-is-unread") === "true" ||
      node.classList?.contains("unread") ||
      /\bunread\b/i.test(node.getAttribute("aria-label") ?? "")
    ) {
      return true;
    }
  }
  return !!item.querySelector(
    "[data-e2e-is-unread='true'], .unread, [class*='unread-badge']"
  );
}

/**
 * Whether the page is asking to pair with a phone, rather than showing
 * conversations.
 *
 * @param {Document} document
 * @returns {boolean}
 */
function isPairingPage(document) {
  const path = document.location?.pathname ?? "";
  return (
    path.startsWith("/web/authentication") ||
    !!document.querySelector(
      "mw-qr-code, mws-qr-code, [data-e2e-qr-code], mw-authentication-container"
    )
  );
}

/**
 * The conversations a Messages for web page lists, in its order (latest
 * first).
 *
 * @param {Document} document
 * @param {number} [now]
 * @returns {{signedIn: boolean, ready: boolean, conversations: {id: string,
 *   name: string, snippet: string, time: number, unread: boolean}[]}}
 *   `ready` is false while a signed-in page has yet to draw its list.
 */
export function readConversations(document, now = Date.now()) {
  let nodes = [];
  for (const selector of ITEM_SELECTORS) {
    nodes = [...document.querySelectorAll(selector)];
    if (nodes.length) {
      break;
    }
  }
  if (!nodes.length) {
    nodes = [
      ...document.querySelectorAll("a[href*='/web/conversations/']"),
    ].filter(link => !/\/web\/conversations\/new\b/.test(link.href));
  }
  if (!nodes.length) {
    const pairing = isPairingPage(document);
    return { signedIn: !pairing, ready: pairing, conversations: [] };
  }
  const conversations = [];
  const seen = new Set();
  let previous = now;
  for (const item of nodes) {
    const link = item.matches("a[href]")
      ? item
      : item.querySelector("a[href*='/web/conversations/']");
    const id = CONVERSATION_LINK.exec(link?.getAttribute("href") ?? "")?.[1];
    if (!id || id === "new" || seen.has(id)) {
      continue;
    }
    seen.add(id);
    // The list runs latest first, so a label that cannot be read is no later
    // than the conversation above it.
    const time =
      timeOfLabel(textIn(item, TIME_SELECTORS), now) ||
      timeOfLabel(
        item.querySelector("[datetime]")?.getAttribute("datetime"),
        now
      ) ||
      previous;
    previous = Math.min(previous, time);
    conversations.push({
      id: decodeURIComponent(id),
      name: textIn(item, NAME_SELECTORS),
      snippet: textIn(item, SNIPPET_SELECTORS),
      time,
      unread: isUnread(item, link),
    });
  }
  return { signedIn: true, ready: true, conversations };
}

/**
 * The panel's chat items: the unread conversations, latest first.
 *
 * @param {{conversations: object[]}} page
 * @returns {object[]}
 */
export function unreadChats(page) {
  return (page?.conversations ?? [])
    .filter(conversation => conversation.unread)
    .map(({ id, name, snippet, time }) => ({
      id,
      sender: name,
      title: snippet,
      snippet: "",
      time,
    }))
    .sort((a, b) => b.time - a.time);
}
