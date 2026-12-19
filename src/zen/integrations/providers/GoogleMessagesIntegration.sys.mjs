// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import {
  ZenIntegrationError,
  nsZenIntegration,
} from "resource:///modules/zen/integrations/ZenIntegration.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  unreadChats:
    "resource:///modules/zen/integrations/ZenGoogleMessagesPage.sys.mjs",
});

const ORIGIN = "https://messages.google.com";
const HOST = "messages.google.com";

// How often a fetch looks at a tab that is still loading.
const PAGE_POLL_MS = 500;

/**
 * The unread conversations in Google Messages for web.
 *
 * Messages for web keeps texts end-to-end encrypted between the phone and
 * the one paired page, which holds the keys, and Google lets only one such
 * page be active at a time. So unlike the other integrations, this one does
 * not fetch on its own: it reads the conversation list of the Messages tab,
 * loading it in the background if it has not been opened yet, and the page
 * tells it when that list changes.
 */
export class nsZenGoogleMessagesIntegration extends nsZenIntegration {
  static type = "google-messages";

  // How long a fetch waits for a loading tab to draw its conversation list.
  pageWaitMs = 20000;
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
   * The Messages tabs in this integration's container, loaded or not.
   *
   * @returns {MozTabbrowserTab[]}
   */
  messagesTabs() {
    const tabs = [];
    for (const window of Services.wm.getEnumerator("navigator:browser")) {
      if (window.closed || !window.gBrowser) {
        continue;
      }
      for (const tab of window.gBrowser.tabs) {
        if (
          !tab.closing &&
          (parseInt(tab.getAttribute("usercontextid"), 10) || 0) ===
            this.userContextId &&
          this.manager.tabURI(tab)?.host === HOST
        ) {
          tabs.push(tab);
        }
      }
    }
    return tabs;
  }

  /**
   * A loaded Messages tab in this integration's container, if any.
   *
   * @returns {MozBrowser | null}
   */
  liveBrowser() {
    for (const tab of this.messagesTabs()) {
      const browser = tab.linkedBrowser;
      if (
        !tab.hasAttribute("pending") &&
        // about: pages have no host, and reading it throws.
        browser?.currentURI?.schemeIs("https") &&
        browser.currentURI.host === HOST &&
        browser.browsingContext?.currentWindowGlobal
      ) {
        return browser;
      }
    }
    return null;
  }

  /**
   * Loads an unloaded Messages tab in the background, as split view does,
   * so its texts can be read without the tab being opened first.
   *
   * @returns {boolean} Whether a tab was woken.
   */
  wakeTab() {
    const tab = this.messagesTabs().find(candidate =>
      candidate.hasAttribute("pending")
    );
    if (!tab) {
      return false;
    }
    const { gBrowser } = tab.documentGlobal;
    gBrowser.insertBrowser(tab);
    // SessionStore restores the tab's saved history on this event.
    gBrowser.tabContainer.dispatchEvent(
      new tab.documentGlobal.CustomEvent("TabSplitViewActivate", {
        detail: { tabs: [tab] },
      })
    );
    return true;
  }

  /**
   * What the loaded page lists.
   *
   * @param {MozBrowser} browser
   * @returns {Promise<{signedIn: boolean, ready: boolean,
   *   conversations: object[]} | null>}
   */
  async readPage(browser) {
    return browser.browsingContext.currentWindowGlobal
      .getActor("ZenIntegrationsPage")
      .sendQuery("ZenIntegrations:ReadConversations");
  }

  /**
   * Reads the page once it has drawn its list, waiting for a tab that is
   * still loading. Gives up after `pageWaitMs`, with what it last read.
   *
   * @returns {Promise<object | null>} The page, or null without a tab.
   */
  async #settledPage() {
    const deadline = Date.now() + this.pageWaitMs;
    let page = null;
    let browser = null;
    for (;;) {
      browser = this.liveBrowser();
      if (browser) {
        try {
          page = await this.readPage(browser);
        } catch (error) {
          // The page is mid-navigation; look again below.
          page = null;
          if (Date.now() >= deadline) {
            throw new ZenIntegrationError(
              "failed",
              `Could not read the page: ${error}`
            );
          }
        }
        if (page?.ready) {
          return page;
        }
      }
      if (Date.now() >= deadline) {
        break;
      }
      await new Promise(resolve => lazy.setTimeout(resolve, PAGE_POLL_MS));
    }
    if (!browser) {
      return null;
    }
    if (!page) {
      throw new ZenIntegrationError("failed", "The page answered nothing");
    }
    return page;
  }

  async fetchItems() {
    if (!this.liveBrowser() && !this.wakeTab()) {
      // No Messages tab in this container at all. What was read before
      // stays; with nothing read yet, the panel offers to open one.
      const { items } = this.manager.status(this.contextKey);
      throw new ZenIntegrationError(
        items.length ? "failed" : "sign-in",
        "No Messages tab is open"
      );
    }
    const page = await this.#settledPage();
    if (!page) {
      throw new ZenIntegrationError("failed", "The Messages tab did not load");
    }
    if (!page.signedIn) {
      throw new ZenIntegrationError("sign-in");
    }
    return lazy.unreadChats(page);
  }
}
