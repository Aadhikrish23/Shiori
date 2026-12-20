// What may be logged about a failure: its class name and a short code, never its message. Messages from the mailbox,
// Google, the AI service or the database can carry addresses, subjects, snippets, tokens or query arguments.
export const errorFields = (e: unknown): { errorName: string; errorCode?: string | number } => {
  const err = e as { name?: unknown; code?: unknown } | null | undefined;
  const code = err?.code;
  return {
    errorName: typeof err?.name === "string" ? err.name : "Error",
    ...(typeof code === "string" || typeof code === "number" ? { errorCode: code } : {}),
  };
};
