// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  readConversations:
    "resource:///modules/zen/integrations/ZenGoogleMessagesPage.sys.mjs",
});

/**
 * Reads what an integration shows from a page that only the loaded tab can
 * see, such as Google Messages for web, whose texts are encrypted for the
 * paired page alone.
 */
export class ZenIntegrationsPageChild extends JSWindowActorChild {
  receiveMessage(message) {
    switch (message.name) {
      case "ZenIntegrations:ReadConversations":
        if (this.document.location.host !== "messages.google.com") {
          return null;
        }
        return lazy.readConversations(this.document);
    }
    return null;
  }
}
