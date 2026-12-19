// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import {
  ZenIntegrationError,
  nsZenIntegration,
} from "resource:///modules/zen/integrations/ZenIntegration.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  accountsOf:
    "resource:///modules/zen/integrations/ZenNotionCalendarApi.sys.mjs",
  calendarsOf:
    "resource:///modules/zen/integrations/ZenNotionCalendarApi.sys.mjs",
  findSessionToken:
    "resource:///modules/zen/integrations/ZenNotionCalendarApi.sys.mjs",
  parseEvents:
    "resource:///modules/zen/integrations/ZenNotionCalendarApi.sys.mjs",
});

// Notion Calendar's web client reads everything from this first-party API,
// one POST per method, signed with the session token it keeps for the
// calendar origin. Events of every connected account (Google, iCloud,
// Outlook and Notion's own) come through it, already merged.
const CALENDAR_ORIGIN = "https://calendar.notion.so";
const API_BASE = "https://calendar-api.notion.so/v2";

// Where a signed-in calendar session leaves its token.
const TOKEN_HOSTS = [
  "calendar.notion.so",
  "calendar-api.notion.so",
  "notion.so",
];

const CLIENT_OS = {
  macosx: "macos",
  win: "windows",
  linux: "linux",
};

/**
 * Today's events from Notion Calendar, across every calendar account
 * connected to it.
 */
export class nsZenNotionCalendarIntegration extends nsZenIntegration {
  static type = "notion-calendar";
  static kind = "events";

  /** The session token, kept in memory only: it lasts a few hours. */
  #session = null;

  static matches(uri) {
    return uri.host === "calendar.notion.so";
  }

  get displayName() {
    return "Notion Calendar";
  }

  get iconURL() {
    return "chrome://browser/content/zen-images/favicons/notion-calendar.svg";
  }

  get homeUrl() {
    return `${CALENDAR_ORIGIN}/`;
  }

  itemUrl(_item) {
    return this.homeUrl;
  }

  /**
   * Values the calendar origin keeps for this container: its cookies and
   * its local storage. The web client's session token is among them.
   *
   * @returns {string[]}
   */
  storedValues() {
    const values = [];
    const originAttributes = { userContextId: this.userContextId };
    for (const host of TOKEN_HOSTS) {
      try {
        for (const cookie of Services.cookies.getCookiesFromHost(
          host,
          originAttributes
        )) {
          values.push(cookie.value);
        }
      } catch {}
    }
    try {
      const principal = Services.scriptSecurityManager.createContentPrincipal(
        Services.io.newURI(CALENDAR_ORIGIN),
        originAttributes
      );
      // Local storage opens only with a window to tie it to; any browser
      // window does, the principal picks the origin and container.
      const window = Services.wm.getMostRecentWindow("navigator:browser");
      const storage = Services.domStorageManager.createStorage(
        window,
        principal,
        principal,
        ""
      );
      for (let i = 0; i < storage.length; i++) {
        values.push(storage.getItem(storage.key(i)));
      }
    } catch {}
    return values;
  }

  /**
   * @returns {string} The session token, or an empty string when the
   *   container keeps none and the API has to go by its cookies alone.
   */
  sessionToken() {
    if (!this.#session || this.#session.expires - 60 * 1000 <= Date.now()) {
      this.#session = lazy.findSessionToken(this.storedValues());
    }
    return this.#session?.token ?? "";
  }

  #headers(token) {
    const headers = {
      Accept: "application/json",
      Origin: CALENDAR_ORIGIN,
      Referer: `${CALENDAR_ORIGIN}/`,
      "x-notion-authenticated": "true",
      "x-timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
      "x-client-type": "web",
      "x-client-platform": "web",
      "x-client-os": CLIENT_OS[AppConstants.platform] ?? AppConstants.platform,
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  #signedOut() {
    this.#session = null;
    delete this.config.calendars;
    this.manager.saveConfig(this);
    return new ZenIntegrationError("sign-in");
  }

  /**
   * Calls a method of the calendar API.
   *
   * @param {string} method - For example "getEvents".
   * @param {object} body
   * @returns {Promise<object>}
   */
  async post(method, body = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = this.sessionToken();
      const { status, text } = await this.fetch(`${API_BASE}/${method}`, {
        body: JSON.stringify(body),
        headers: this.#headers(token),
      });
      if (status === 401 || status === 403) {
        // The tab may have renewed its token since this one was read.
        if (token && attempt === 0) {
          this.#session = null;
          continue;
        }
        throw this.#signedOut();
      }
      if (status !== 200) {
        throw new ZenIntegrationError("failed", `HTTP ${status} for ${method}`);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new ZenIntegrationError(
          "failed",
          `${method} did not answer JSON`
        );
      }
    }
  }

  /**
   * The calendars shown in the app's sidebar, from every connected account,
   * looked up once and kept.
   *
   * @returns {Promise<object[]>}
   */
  async #calendars() {
    if (this.config.calendars?.length) {
      return this.config.calendars;
    }
    const accounts = lazy.accountsOf(await this.post("getUser"));
    if (!accounts.length) {
      throw this.#signedOut();
    }
    const calendars = lazy.calendarsOf(
      await this.post("getCalendarLists", {
        queries: accounts.map(({ provider, accountId }) => ({
          provider,
          accountId,
        })),
      }),
      accounts
    );
    if (!calendars.length) {
      throw new ZenIntegrationError("failed", "No calendars found");
    }
    this.config.calendars = calendars;
    this.manager.saveConfig(this);
    return calendars;
  }

  async fetchItems() {
    const calendars = await this.#calendars();
    const { start, end } = this.eventsWindow;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const timeMin = Math.min(start, today.getTime());
    const timeMax = Math.max(end, tomorrow.getTime());

    let answer;
    try {
      answer = await this.post("getEvents", {
        queries: calendars.map(({ provider, accountId, calendarId }) => ({
          provider,
          accountId,
          calendarId,
          timeMin,
          timeMax,
        })),
      });
    } catch (error) {
      if (error.code === "failed") {
        // A calendar may have been removed in the app; list them again.
        delete this.config.calendars;
        this.manager.saveConfig(this);
      }
      throw error;
    }
    const now = Date.now();
    return lazy
      .parseEvents(answer, calendars)
      .filter(item => (item.allDay ? item.end > now : item.start < end));
  }
}
