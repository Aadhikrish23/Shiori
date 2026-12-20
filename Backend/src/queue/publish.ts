// Redis pub/sub publishing behind a seam. The real client is loaded on first use, so importing
// the job code never opens a Redis connection.
export type Publish = (channel: string, payload: unknown) => Promise<void>;

const realPublish: Publish = async (channel, payload) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { pubClient } = require("../config/redis") as typeof import("../config/redis");
  await pubClient.publish(channel, JSON.stringify(payload));
};

let override: Publish | null = null;

export const publish: Publish = (channel, payload) => (override ?? realPublish)(channel, payload);

// Test seam: capture or replace publishing; null restores the real one.
export const setPublisher = (fake: Publish | null) => {
  override = fake;
};
