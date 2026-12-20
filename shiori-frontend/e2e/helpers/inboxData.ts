import { ACCOUNT_ID, CONN_A, CONN_B, CONN_C, defaultSchedule, seededState, type MockEmail, type MockState } from "./mockApi";

export const A = "asha@example.com";
export const B = "studio@example.com";
export const C = "billing@example.com";

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

export const mail = (n: number, connectionId: string, over: Partial<MockEmail> = {}): MockEmail => ({
  id: `x${n}`,
  connectionId,
  externalId: `ext-x${n}`,
  subject: `Message number ${n}`,
  from: `Sender ${n} <sender${n}@example.org>`,
  snippet: `Preview of message ${n}.`,
  body: `<p>Body of message ${n}</p>`,
  category: "Finance",
  type: "primary",
  action: "info",
  confidence: 0.8,
  isArchived: false,
  isImportant: false,
  processedAt: iso(n),
  receivedAt: iso(n + 3),
  ...over,
});

/**
 * Three mailboxes, all connected (asha, studio, billing), each with mail. The seeded state's two mailboxes keep their
 * messages (m1 and m2 in asha, m3 and m4 in studio); billing gets two of its own. asha runs every hour and ran 20
 * minutes ago, billing runs daily, studio is not scheduled.
 */
export const threeMailboxes = (): MockState => {
  const state = seededState();
  state.connections[1].status = "active";
  state.connections[0].schedule = defaultSchedule({
    enabled: true,
    type: "interval",
    intervalMinutes: 60,
    lastScheduledRunAt: iso(20),
    lastProcessedAt: iso(20),
  });
  state.connections.push({
    id: CONN_C,
    accountId: ACCOUNT_ID,
    provider: "gmail",
    address: C,
    status: "active",
    schedule: defaultSchedule({ enabled: true, type: "daily", dailyTime: "09:30", lastProcessedAt: iso(300) }),
    isRunning: false,
    lastProcessedAt: iso(300),
  });
  state.emails.push(
    mail(21, CONN_C, {
      subject: "Receipt from the print shop",
      from: "Print Shop <hello@print.example>",
      category: "Finance",
      action: "info",
      processedAt: iso(10),
    }),
    mail(22, CONN_C, {
      subject: "Your parcel has shipped",
      from: "Courier <track@courier.example>",
      category: "Updates",
      type: "update",
      action: "waiting",
      processedAt: iso(35),
    }),
  );
  return state;
};

export { CONN_A, CONN_B, CONN_C };

/** `count` connected mailboxes: the three of `threeMailboxes`, then `box4@example.com` and on (no schedule, no mail). */
export const manyMailboxes = (count: number): MockState => {
  const state = threeMailboxes();
  for (let i = 4; i <= count; i++)
    state.connections.push({
      id: `dddddddd-dddd-4ddd-8ddd-${String(i).padStart(12, "0")}`,
      accountId: ACCOUNT_ID,
      provider: "gmail",
      address: `box${i}@example.com`,
      status: "active",
      schedule: defaultSchedule({ enabled: false }),
      isRunning: false,
      lastProcessedAt: null,
    });
  return state;
};
