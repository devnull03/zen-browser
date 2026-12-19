/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_matching_tabs() {
  await ZenIntegrationsManager.init();
  const cases = [
    ["https://calendar.notion.so/", "notion-calendar:0:calendar.notion.so"],
    [
      "https://calendar.notion.so/week/2026-12-14",
      "notion-calendar:0:calendar.notion.so",
    ],
    ["https://app.notion.com/p/Welcome-4320", "notion:0:app.notion.com"],
    ["https://www.notion.com/product/calendar", null],
  ];
  for (const [url, expected] of cases) {
    const tab = addNotionCalendarTab(url);
    const integration = ZenIntegrationsManager.integrationFor(tab);
    Assert.equal(
      integration?.contextKey ?? null,
      expected,
      `${url} resolves to ${expected}`
    );
    if (integration?.type === "notion-calendar") {
      Assert.equal(integration.displayName, "Notion Calendar");
      Assert.equal(integration.kind, "events");
      Assert.equal(integration.homeUrl, "https://calendar.notion.so/");
      Assert.equal(
        integration.itemUrl({ id: "e1" }),
        "https://calendar.notion.so/",
        "An event opens the calendar in its tab"
      );
    }
    if (integration) {
      forgetContext(integration.contextKey);
    }
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(function test_parsing() {
  const { accountsOf, calendarsOf, parseEvents, meetingUrlOf } =
    NotionCalendarApi;
  const accounts = accountsOf(notionCalendarUser());
  Assert.deepEqual(
    accounts,
    [
      { accountId: "acc-google", provider: "google", email: "me@gmail.com" },
      { accountId: "acc-icloud", provider: "icloud", email: "me@icloud.com" },
      {
        accountId: "acc-outlook",
        provider: "outlook",
        email: "me@outlook.com",
      },
    ],
    "Every connected account, whatever its provider"
  );
  Assert.deepEqual(accountsOf({}), [], "No accounts, none listed");

  const calendars = calendarsOf(
    notionCalendarLists(
      accounts.map(({ provider, accountId }) => ({ provider, accountId }))
    ),
    accounts
  );
  Assert.deepEqual(
    calendars.map(c => c.calendarId),
    ["acc-google-main", "acc-icloud-main", "acc-outlook-main"],
    "Hidden calendars are left out"
  );
  Assert.equal(calendars[0].color, "#123456", "The calendar color is kept");

  const start = inHours(1).getTime();
  const end = inHours(2).getTime();
  const items = parseEvents(
    {
      results: [
        {
          provider: "google",
          accountId: "acc-google",
          calendarId: "acc-google-main",
          events: [
            notionCalendarEvent({
              id: "g1",
              title: "Standup",
              start,
              end,
              iCalUID: "shared@uid",
              hangoutLink: "https://meet.google.com/abc-defg-hij",
            }),
            notionCalendarEvent({
              id: "g2",
              title: "Gone",
              start,
              end,
              status: "cancelled",
            }),
          ],
        },
        {
          provider: "outlook",
          accountId: "acc-outlook",
          calendarId: "acc-outlook-main",
          events: [
            notionCalendarEvent({
              id: "o1",
              title: "Standup",
              start,
              end,
              iCalUID: "shared@uid",
            }),
            notionCalendarEvent({
              id: "o2",
              title: "Review",
              start: start + 30 * 60000,
              end,
              onlineMeeting: {
                joinUrl: "https://teams.microsoft.com/l/meetup-join/xyz",
              },
            }),
          ],
        },
        {
          provider: "icloud",
          accountId: "acc-icloud",
          calendarId: "acc-icloud-main",
          events: [
            notionCalendarEvent({
              id: "i1",
              title: "Holiday",
              start: todayAt(0).getTime(),
              end: todayAt(0).getTime() + DAY_MS,
              allDay: true,
            }),
            notionCalendarEvent({
              id: "i2",
              title: "  Dentist   call ",
              start: start + 10 * 60000,
              end,
              location: "Zoom: https://us02web.zoom.us/j/123456?pwd=x).",
            }),
          ],
        },
      ],
    },
    calendars
  );
  Assert.deepEqual(
    items.map(item => [item.title, item.provider]),
    [
      ["Holiday", "icloud"],
      ["Standup", "google"],
      ["Dentist call", "icloud"],
      ["Review", "outlook"],
    ],
    "All accounts merged: all-day first, then by start, shared invites once"
  );
  Assert.ok(items[0].allDay, "A date-only event is all day");
  Assert.equal(items[1].meetUrl, "https://meet.google.com/abc-defg-hij");
  Assert.equal(items[1].color, "#123456", "Events take their calendar color");
  Assert.equal(
    items[2].meetUrl,
    "https://us02web.zoom.us/j/123456?pwd=x",
    "A meeting link in the location, without trailing punctuation"
  );
  Assert.equal(
    items[3].meetUrl,
    "https://teams.microsoft.com/l/meetup-join/xyz",
    "Outlook's online meeting"
  );
  Assert.equal(meetingUrlOf({ location: "Room 4" }), "", "No link, no call");
  Assert.deepEqual(parseEvents({ error: "x" }), []);
});

add_task(function test_session_token() {
  const { findSessionToken, jwtPayload } = NotionCalendarApi;
  const now = Date.now();
  const soon = fakeJwt(Math.floor(now / 1000) + 30);
  const later = fakeJwt(Math.floor(now / 1000) + 3600);
  const latest = fakeJwt(Math.floor(now / 1000) + 7200);
  Assert.equal(jwtPayload("not-a-token"), null);
  Assert.equal(findSessionToken(["plain", "{}"], now), null, "No JWT");
  Assert.equal(
    findSessionToken([soon], now),
    null,
    "A token about to expire is not used"
  );
  Assert.equal(
    findSessionToken(
      [later, JSON.stringify({ auth: { token: `Bearer ${latest}` } })],
      now
    )?.token,
    latest,
    "The longest-lived token, plain or inside a JSON value"
  );
  const session = fakeJwt(Math.floor(now / 1000) + 3600, { type: "session" });
  const refresh = fakeJwt(Math.floor(now / 1000) + 86400 * 60, {
    type: "refresh",
  });
  Assert.equal(
    findSessionToken(
      [JSON.stringify({ accessToken: session, refreshToken: refresh })],
      now
    )?.token,
    session,
    "The session token, not the longer-lived refresh token the API refuses"
  );
  Assert.equal(
    findSessionToken([refresh], now),
    null,
    "A refresh token alone is no session"
  );
});

add_task(async function test_fetch_flow() {
  const tab = addNotionCalendarTab();
  const integration = ZenIntegrationsManager.integrationFor(tab);
  const { contextKey } = integration;
  const sandbox = sinon.createSandbox();
  registerCleanupFunction(() => sandbox.restore());
  registerCleanupFunction(() => forgetContext(contextKey));
  const valid = fakeJwt(Math.floor(Date.now() / 1000) + 3600);
  const stored = sandbox.stub(integration, "storedValues").returns([valid]);

  stubNotionCalendarApi(sandbox, integration, { accepts: () => false });
  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(
    ZenIntegrationsManager.status(contextKey).error,
    "sign-in",
    "A refused session means signing in"
  );

  const start = inHours(1).getTime();
  const fetchStub = stubNotionCalendarApi(sandbox, integration, {
    accepts: token => token === valid,
    events: {
      "acc-google": [
        { id: "g1", title: "Standup", start, end: start + 30 * 60000 },
      ],
      "acc-icloud": [
        {
          id: "i1",
          title: "Gym",
          start: start + 60 * 60000,
          end: start + 90 * 60000,
        },
      ],
      "acc-outlook": [
        {
          id: "o1",
          title: "1:1",
          start: start + 30 * 60000,
          end: start + 60 * 60000,
        },
      ],
    },
  });
  await ZenIntegrationsManager.refresh(integration, { force: true });
  let status = ZenIntegrationsManager.status(contextKey);
  Assert.equal(status.error, null);
  Assert.deepEqual(
    status.items.map(item => item.title),
    ["Standup", "1:1", "Gym"],
    "Events of the Google, Outlook and iCloud accounts in one timeline"
  );
  Assert.equal(
    integration.config.calendars.length,
    3,
    "The visible calendars are remembered"
  );
  Assert.equal(fetchStub.callCount, 3, "User, calendar lists, then events");
  const eventsCall = JSON.parse(fetchStub.lastCall.args[1].body);
  Assert.ok(
    eventsCall.queries.every(q => q.timeMin < q.timeMax),
    "Each calendar is asked for a time window"
  );

  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(
    fetchStub.callCount,
    4,
    "The calendars are not looked up again, only the events"
  );

  // The tab renews its token; the one read earlier is refused once.
  const renewed = fakeJwt(Math.floor(Date.now() / 1000) + 7200);
  const renewStub = stubNotionCalendarApi(sandbox, integration, {
    accepts: token => token === renewed,
  });
  stored.returns([renewed]);
  await ZenIntegrationsManager.refresh(integration, { force: true });
  Assert.equal(
    ZenIntegrationsManager.status(contextKey).error,
    null,
    "A refused token is read again before giving up"
  );
  Assert.equal(renewStub.callCount, 2, "Refused once, then let through");

  stubNotionCalendarApi(sandbox, integration, { accepts: () => false });
  await ZenIntegrationsManager.refresh(integration, { force: true });
  status = ZenIntegrationsManager.status(contextKey);
  Assert.equal(status.error, "sign-in");
  Assert.deepEqual(status.items, [], "Signing out drops the events");
  Assert.equal(
    integration.config.calendars,
    undefined,
    "Signing out forgets the calendars"
  );
  BrowserTestUtils.removeTab(tab);
});
