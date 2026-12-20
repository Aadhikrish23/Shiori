import { BatchEmailInput, BatchEmailOutput, EmailInput, EmailOutput } from "../types/email";
import type { AxiosInstance } from "axios";
import axios from "axios";
import { AiBadAnswer, AiUnavailable } from "./aiErrors";
import type { Tone } from "../utils/replyText";

// The client refuses to load without AI_SERVICE_URL, so it is loaded when first used.
const aiClient = async (): Promise<AxiosInstance> => (await import("../config/axios")).default;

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
  const res = await (await aiClient()).post("/ai/label/describe", data);
  return res.data.description;
}

export type ReplyAiInput = {
  email: { subject: string; sender: string; body: string };
  tone: Tone;
};

// A reply is written in one pass by a model: 45 s, not the 300 s of the classifier.
const replyTimeoutMs = () => Number(process.env.AI_REPLY_TIMEOUT_MS) || 45000;

// Asks the AI service for one reply. Sends exactly {email:{subject,sender,body}, tone} and nothing else.
// No answer, a timeout or a 5xx is AiUnavailable; a 200 without text, or the service's own 502 (it got
// nothing usable from the model), is AiBadAnswer; a 4xx is our bug and
// is rethrown as is; a cancel (opts.signal) is rethrown so the caller can ignore it.
export async function suggestReply(
  data: ReplyAiInput,
  opts: { signal?: AbortSignal; timeoutMs?: number; http?: { post: AxiosInstance["post"] } } = {},
): Promise<{ body: string }> {
  const http = opts.http ?? (await aiClient());
  let res;
  try {
    res = await http.post(
      "/ai/email/suggest-reply",
      { email: data.email, tone: data.tone },
      { timeout: opts.timeoutMs ?? replyTimeoutMs(), signal: opts.signal },
    );
  } catch (err) {
    if (axios.isCancel(err) || (err as { code?: string })?.code === "ERR_CANCELED") throw err;
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      // The AI service answers 502 when the model said nothing usable (its contract), which is not "down".
      if (status === 502) throw new AiBadAnswer();
      if (status === undefined || status >= 500) throw new AiUnavailable(); // refused, DNS, timeout, 5xx
    }
    throw err;
  }
  const body = res.data?.body;
  if (typeof body !== "string" || !body.trim()) throw new AiBadAnswer();
  return { body };
}
