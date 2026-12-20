// Publishing job events (progress, completion) behind a seam. The default does nothing: inside Hina the status the UI polls
// lives in the database, and standalone installs the Redis publisher at startup (see standalone/bullQueue.ts).
export type Publish = (channel: string, payload: unknown) => Promise<void>;

const noPublish: Publish = async () => {};

let override: Publish | null = null;

export const publish: Publish = (channel, payload) => (override ?? noPublish)(channel, payload);

// Installs a publisher (the Redis one in standalone, a capture in tests); null restores the no-op.
export const setPublisher = (fake: Publish | null) => {
  override = fake;
};
