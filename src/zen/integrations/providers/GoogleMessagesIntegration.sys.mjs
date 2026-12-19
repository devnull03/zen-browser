// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import {
  ZenIntegrationError,
  nsZenIntegration,
} from "resource:///modules/zen/integrations/ZenIntegration.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  unreadChats:
    "resource:///modules/zen/integrations/ZenGoogleMessagesPage.sys.mjs",
});

const ORIGIN = "https://messages.google.com";
const HOST = "messages.google.com";

/**
 * The unread conversations in Google Messages for web.
 *
 * Messages for web keeps texts end-to-end encrypted between the phone and
 * the one paired page, which holds the keys, and Google lets only one such
 * page be active at a time. So unlike the other integrations, this one does
 * not fetch on its own: it reads the conversation list of the Messages tab
 * that is already open, and keeps showing what it last read while that tab
 * is unloaded.
 */
export class nsZenGoogleMessagesIntegration extends nsZenIntegration {
  static type = "google-messages";
  static kind = "chats";

  static matches(uri) {
    return uri.host === HOST && uri.filePath.startsWith("/web");
  }

  get displayName() {
    return "Google Messages";
  }

  get iconURL() {
    return "chrome://browser/content/zen-images/favicons/google-messages.svg";
  }

  get homeUrl() {
    return `${ORIGIN}/web/conversations`;
  }

  get composeUrl() {
    return `${ORIGIN}/web/conversations/new`;
  }

  itemUrl(item) {
    return item.id
      ? `${ORIGIN}/web/conversations/${encodeURIComponent(item.id)}`
      : this.homeUrl;
  }

  /**
   * A loaded Messages tab in this integration's container, if any.
   *
   * @returns {MozBrowser | null}
   */
  liveBrowser() {
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      if (window.closed || !window.gBrowser) {
        continue;
      }
      for (const tab of window.gBrowser.tabs) {
        const browser = tab.linkedBrowser;
        if (
          !tab.closing &&
          (parseInt(tab.getAttribute("usercontextid"), 10) || 0) ===
            this.userContextId &&
          // about: pages have no host, and reading it throws.
          browser?.currentURI?.schemeIs("https") &&
          browser.currentURI.host === HOST &&
          browser.browsingContext?.currentWindowGlobal
        ) {
          return browser;
        }
      }
    }
    return null;
  }

  /**
   * What the loaded page lists.
   *
   * @param {MozBrowser} browser
   * @returns {Promise<{signedIn: boolean, conversations: object[]} | null>}
   */
  async readPage(browser) {
    return browser.browsingContext.currentWindowGlobal
      .getActor("ZenIntegrationsPage")
      .sendQuery("ZenIntegrations:ReadConversations");
  }

  async fetchItems() {
    const browser = this.liveBrowser();
    if (!browser) {
      // Nothing to read until the tab loads. What was read before stays;
      // with nothing read yet, the panel offers to open the tab.
      const { items } = this.manager.status(this.contextKey);
      throw new ZenIntegrationError(
        items.length ? "failed" : "sign-in",
        "The Messages tab is not loaded"
      );
    }
    let page;
    try {
      page = await this.readPage(browser);
    } catch (error) {
      throw new ZenIntegrationError(
        "failed",
        `Could not read the page: ${error}`
      );
    }
    if (!page) {
      throw new ZenIntegrationError("failed", "The page answered nothing");
    }
    if (!page.signedIn) {
      throw new ZenIntegrationError("sign-in");
    }
    return lazy.unreadChats(page);
  }
}
