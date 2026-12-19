// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ZenIntegrationsManager:
    "resource:///modules/zen/integrations/ZenIntegrationsManager.sys.mjs",
});

/**
 * The parent side of ZenIntegrationsPageChild. Integrations ask the child
 * through `sendQuery`; the child says only that its list changed, and the
 * integration reads it afresh. Nothing the page sends is acted on.
 */
export class ZenIntegrationsPageParent extends JSWindowActorParent {
  receiveMessage(message) {
    switch (message.name) {
      case "ZenIntegrations:PageChanged":
        this.#refresh();
        break;
    }
    return null;
  }

  #refresh() {
    const browser = this.browsingContext.top.embedderElement;
    const tab = browser?.documentGlobal?.gBrowser?.getTabForBrowser(browser);
    if (!tab) {
      return;
    }
    const manager = lazy.ZenIntegrationsManager;
    const integration = manager.integrationFor(tab);
    if (integration && manager.isActive(integration)) {
      manager.refresh(integration, { force: true });
    }
  }
}
