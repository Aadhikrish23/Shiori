import { BatchEmailInput, BatchEmailOutput, EmailInput, EmailOutput } from "../types/email";
import type { AxiosInstance } from "axios";
import axios from "axios";
import { AiBadAnswer, AiRejected, AiUnavailable } from "./aiErrors";
import type { Tone } from "../utils/replyText";
import { runtime } from "../module/runtime";

// Built from the bound settings when first used (and again if the URL changes). No URL: the assistant is not available.
let cached: { url: string; client: AxiosInstance } | null = null;
const aiClient = async (): Promise<AxiosInstance> => {
  const url = runtime().settings.aiServiceUrl;
  if (!url) throw new AiUnavailable();
  if (cached?.url !== url) cached = { url, client: axios.create({ baseURL: url, timeout: 300000 }) };
  return cached.client;
};

export async function classifyEmail(
  data: EmailInput
): Promise<EmailOutput> {
  const res = await (await aiClient()).post("/ai/email/classify", data);
  return res.data;
}
export async function classifyEmailsBatch(
  data: BatchEmailInput
): Promise<BatchEmailOutput[]> {
  const res = await (await aiClient()).post("/ai/email/classify-batch", data);
  return res.data;
}
export async function generateLabelDescription(data: {
  name: string;
  tags: string[];
}): Promise<string> {
  const client = await aiClient();
  try {
    const res = await client.post("/ai/label/describe", data);
    return res.data.description;
  } catch (err) {
    // No answer, a timeout or a 5xx (and 408/429, a service that is slow or busy): not available right now. Nothing of the
    // upstream error travels on. Any other failure keeps its own path.
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      if (status === undefined || status >= 500 || status === 408 || status === 429) throw new AiUnavailable();
    }
    throw err;
  }
}

export type ReplyAiInput = {
  email: { subject: string; sender: string; body: string };
  tone: Tone;
};

// A reply is written in one pass by a model: 45 s, not the 300 s of the classifier.
const replyTimeoutMs = () => runtime().settings.aiReplyTimeoutMs;

// Asks the AI service for one reply. Sends exactly {email:{subject,sender,body}, tone} and nothing else.
// No answer, a timeout or a 5xx is AiUnavailable; a 200 without text, or the service's own 502 (it got
// nothing usable from the model), is AiBadAnswer; a 4xx other than 408/429 is our bug and
// becomes AiRejected (the status number only); a cancel (opts.signal) is rethrown so the caller can ignore it.
export async function suggestReply(
  data: ReplyAiInput,
  opts: { signal?: AbortSignal; timeoutMs?: number; http?: { post: AxiosInstance["post"] } } = {},
): Promise<{ body: string }> {
  const http = opts.http ?? (await aiClient());
  let res;
  try {
    res = await http.post(
      "/ai/email/suggest-reply",
      // Rebuilt field by field: whatever else sits on the objects handed in never goes out.
      { email: { subject: data.email.subject, sender: data.email.sender, body: data.email.body }, tone: data.tone },
      { timeout: opts.timeoutMs ?? replyTimeoutMs(), signal: opts.signal },
    );
  } catch (err) {
    if (axios.isCancel(err) || (err as { code?: string })?.code === "ERR_CANCELED") throw err;
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      // The AI service answers 502 when the model said nothing usable (its contract), which is not "down".
      if (status === 502) throw new AiBadAnswer();
      // Refused, DNS, timeout, 5xx; and 408/429 (the service or a gateway in front of it is slow or busy, which
      // is "not available right now", not a bug of ours).
      if (status === undefined || status >= 500 || status === 408 || status === 429) throw new AiUnavailable();
      throw new AiRejected(status); // 4xx: only the number is kept
    }
    throw err;
  }
  const body = res.data?.body;
  if (typeof body !== "string" || !body.trim()) throw new AiBadAnswer();
  return { body };
}
