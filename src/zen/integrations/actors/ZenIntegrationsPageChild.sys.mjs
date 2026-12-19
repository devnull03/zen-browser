// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  readConversations:
    "resource:///modules/zen/integrations/ZenGoogleMessagesPage.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const HOST = "messages.google.com";

// How long the page has to stay still before the parent hears of a change.
// The list redraws in bursts as messages arrive and as it first loads.
const SETTLE_MS = 1000;

/**
 * Reads what an integration shows from a page that only the loaded tab can
 * see, such as Google Messages for web, whose texts are encrypted for the
 * paired page alone. Tells the parent when what it lists changes, so the
 * panel follows the page instead of waiting for the next poll.
 */
export class ZenIntegrationsPageChild extends JSWindowActorChild {
  #observer = null;
  #timer = null;
  #lastSeen = null;

  #isMessagesPage() {
    return (
      this.browsingContext === this.browsingContext.top &&
      this.document?.location?.host === HOST
    );
  }

  receiveMessage(message) {
    switch (message.name) {
      case "ZenIntegrations:ReadConversations":
        if (!this.#isMessagesPage()) {
          return null;
        }
        return lazy.readConversations(this.document);
    }
    return null;
  }

  handleEvent(event) {
    switch (event.type) {
      case "DOMContentLoaded":
      case "pageshow":
        this.#watch();
        break;
      case "pagehide":
        this.#unwatch();
        break;
    }
  }

  didDestroy() {
    this.#unwatch();
  }

  #watch() {
    if (this.#observer || !this.#isMessagesPage() || !this.document.body) {
      return;
    }
    this.#observer = new this.contentWindow.MutationObserver(() =>
      this.#schedule()
    );
    this.#observer.observe(this.document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "data-e2e-is-unread", "aria-label"],
    });
    this.#schedule();
  }

  #unwatch() {
    this.#observer?.disconnect();
    this.#observer = null;
    if (this.#timer) {
      lazy.clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#lastSeen = null;
  }

  #schedule() {
    if (this.#timer) {
      lazy.clearTimeout(this.#timer);
    }
    this.#timer = lazy.setTimeout(() => {
      this.#timer = null;
      this.#report();
    }, SETTLE_MS);
  }

  #report() {
    if (!this.#observer || !this.#isMessagesPage()) {
      return;
    }
    const page = lazy.readConversations(this.document);
    if (!page.ready) {
      return;
    }
    // Only what the panel shows counts; typing indicators and the open
    // thread redraw the page all the time.
    const seen = JSON.stringify([
      page.signedIn,
      page.conversations
        .filter(conversation => conversation.unread)
        .map(({ id, snippet }) => [id, snippet]),
    ]);
    if (seen === this.#lastSeen) {
      return;
    }
    this.#lastSeen = seen;
    try {
      this.sendAsyncMessage("ZenIntegrations:PageChanged");
    } catch {
      // The actor is going away with the page.
    }
  }
}
