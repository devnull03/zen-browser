/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_matching_tabs() {
  await ZenIntegrationsManager.init();
  const cases = [
    [
      "https://messages.google.com/web/conversations",
      "google-messages:0:messages.google.com",
    ],
    [
      "https://messages.google.com/web/conversations/42",
      "google-messages:0:messages.google.com",
    ],
    ["https://messages.google.com/", null],
  ];
  for (const [url, expected] of cases) {
    const tab = addMessagesTab(url);
    const integration = ZenIntegrationsManager.integrationFor(tab);
    Assert.equal(
      integration?.contextKey ?? null,
      expected,
      `${url} resolves to ${expected}`
    );
    if (integration) {
      Assert.equal(integration.displayName, "Google Messages");
      Assert.equal(integration.kind, "chats");
      Assert.equal(
        integration.homeUrl,
        "https://messages.google.com/web/conversations"
      );
      Assert.equal(
        integration.composeUrl,
        "https://messages.google.com/web/conversations/new"
      );
      Assert.equal(
        integration.itemUrl({ id: "42" }),
        "https://messages.google.com/web/conversations/42",
        "A conversation opens in the tab"
      );
      forgetContext(integration.contextKey);
    }
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(function test_time_labels() {
  const { timeOfLabel } = GoogleMessagesPage;
  const now = new Date(2026, 11, 19, 15, 30).getTime(); // Sat, 3:30 PM
  const at = (...args) => new Date(...args).getTime();
  const cases = [
    ["Now", now],
    ["Just now", now],
    ["5 min", now - 5 * 60000],
    ["2 hr", now - 2 * 3600000],
    ["10:24 AM", at(2026, 11, 19, 10, 24)],
    ["12:05 AM", at(2026, 11, 19, 0, 5)],
    ["11:00 PM", at(2026, 11, 18, 23, 0)],
    ["14:10", at(2026, 11, 19, 14, 10)],
    ["Yesterday", at(2026, 11, 18, 12)],
    ["Mon", at(2026, 11, 14, 12)],
    ["Sat", at(2026, 11, 12, 12)],
    ["Dec 3", at(2026, 11, 3, 12)],
    ["Dec 25", at(2025, 11, 25, 12)],
    ["Mar 4, 2024", at(2024, 2, 4, 12)],
    ["", 0],
    ["gestern", 0],
  ];
  for (const [label, expected] of cases) {
    Assert.equal(timeOfLabel(label, now), expected, `"${label}"`);
  }
});

add_task(function test_reading_the_page() {
  const { readConversations, unreadChats } = GoogleMessagesPage;
  const now = Date.now();
  const page = readConversations(
    messagesPage([
      {
        id: "1",
        name: "Mom",
        snippet: "Call me   when you can",
        time: "5 min",
        unread: true,
      },
      { id: "2", name: "Sam", snippet: "ok", time: "1 hr" },
      { id: "3", name: "Bank", snippet: "", time: "odd label", unread: true },
      { id: "1", name: "Mom again", unread: true },
    ]),
    now
  );
  Assert.ok(page.signedIn, "A conversation list means a paired page");
  Assert.deepEqual(
    page.conversations.map(c => [c.id, c.name, c.snippet, c.unread]),
    [
      ["1", "Mom", "Call me when you can", true],
      ["2", "Sam", "ok", false],
      ["3", "Bank", "", true],
    ],
    "Each conversation once, without the new-chat link"
  );
  Assert.equal(page.conversations[0].time, now - 5 * 60000);
  Assert.equal(
    page.conversations[2].time,
    page.conversations[1].time,
    "An unreadable label is placed no later than the one above"
  );
  Assert.deepEqual(
    unreadChats(page).map(chat => [chat.sender, chat.title]),
    [
      ["Mom", "Call me when you can"],
      ["Bank", ""],
    ],
    "Only unread conversations, latest first"
  );

  const pairing = new DOMParser().parseFromString(
    "<html><body><mw-authentication-container><mw-qr-code></mw-qr-code></mw-authentication-container></body></html>",
    "text/html"
  );
  Assert.deepEqual(
    readConversations(pairing),
    { signedIn: false, ready: true, conversations: [] },
    "The pairing page means signing in"
  );
  Assert.deepEqual(
    readConversations(
      new DOMParser().parseFromString("<p>loading</p>", "text/html")
    ),
    { signedIn: true, ready: false, conversations: [] },
    "A page still loading is not taken for a signed-out one"
  );
});

add_task(async function test_fetch_flow() {
  const tab = addMessagesTab();
  const integration = ZenIntegrationsManager.integrationFor(tab);
  const { contextKey } = integration;
  const sandbox = sinon.createSandbox();
  registerCleanupFunction(() => sandbox.restore());
  registerCleanupFunction(() => forgetContext(contextKey));

  integration.pageWaitMs = 0;
  const live = sandbox.stub(integration, "liveBrowser").returns(null);
  const wake = sandbox.stub(integration, "wakeTab").returns(false);
  const read = sandbox.stub(integration, "readPage");

  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(
    ZenIntegrationsManager.status(contextKey).error,
    "sign-in",
    "Nothing read and no Messages tab: the panel offers to open one"
  );

  // An unloaded tab is loaded in the background and read once it draws.
  wake.callsFake(() => {
    live.returns({});
    return true;
  });
  read
    .onFirstCall()
    .resolves({ signedIn: true, ready: false, conversations: [] });
  read.resolves({ signedIn: false, ready: true, conversations: [] });
  integration.pageWaitMs = 5000;
  await ZenIntegrationsManager.refresh(integration, { force: true });
  integration.pageWaitMs = 0;
  Assert.ok(wake.calledOnce, "The unloaded tab was woken");
  Assert.equal(read.callCount, 2, "The fetch waited for the list to draw");
  Assert.equal(
    ZenIntegrationsManager.status(contextKey).error,
    "sign-in",
    "An unpaired page means signing in"
  );
  wake.resetBehavior();
  wake.returns(false);
  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(
    ZenIntegrationsManager.status(contextKey).error,
    "sign-in",
    "An unpaired page means signing in"
  );

  read.resolves({
    signedIn: true,
    ready: true,
    conversations: [
      { id: "1", name: "Mom", snippet: "Dinner?", time: 2000, unread: true },
      { id: "2", name: "Sam", snippet: "ok", time: 3000, unread: false },
      { id: "3", name: "Ana", snippet: "Hey", time: 1000, unread: true },
    ],
  });
  await ZenIntegrationsManager.refresh(integration, { force: true });
  let status = ZenIntegrationsManager.status(contextKey);
  Assert.equal(status.error, null);
  Assert.deepEqual(
    status.items.map(item => item.sender),
    ["Mom", "Ana"],
    "The unread conversations, latest first"
  );

  live.returns(null);
  await ZenIntegrationsManager.refresh(integration, { force: true });
  status = ZenIntegrationsManager.status(contextKey);
  Assert.equal(status.error, "failed", "The tab was unloaded");
  Assert.deepEqual(
    status.items.map(item => item.sender),
    ["Mom", "Ana"],
    "What was read before stays while the tab is unloaded"
  );

  live.returns({});
  read.resolves({ signedIn: true, ready: false, conversations: [] });
  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.deepEqual(
    ZenIntegrationsManager.status(contextKey).items,
    [],
    "A list that never draws reads as empty, until the page says it changed"
  );

  live.returns({});
  read.rejects(new Error("actor gone"));
  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(ZenIntegrationsManager.status(contextKey).error, "failed");
  BrowserTestUtils.removeTab(tab);
});
