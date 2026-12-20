import "server-only";

/**
 * Minimal client for OpenAI-compatible chat completions endpoints (Grandpa AI and
 * Meta's Llama API both speak this format). Plain fetch: no SDK dependency.
 */

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  /** Grandpa AI's name for the output limit. */
  max_tokens?: number;
  /** Llama API's name for the output limit. */
  max_completion_tokens?: number;
  temperature?: number;
  response_format?: { type: "json_schema"; json_schema: { name: string; schema: Record<string, unknown> } };
  /** Grandpa AI options: https://libgrandpaai.com/developers.html */
  grandpa?: { mode?: "chat" | "code"; persona?: string; language?: string };
};

export type ChatResponse = {
  choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null } }[];
};

/** The API answered with a non-2xx status. `message` is the provider's text, for logs only. */
export class ChatApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** The provider's machine-readable error code, e.g. "credit_used_up". */
    public code: string | null = null,
  ) {
    super(message);
    this.name = "ChatApiError";
  }
}

/** The request didn't finish within the timeout. */
export class ChatTimeoutError extends Error {
  constructor() {
    super("Chat completion request timed out");
    this.name = "ChatTimeoutError";
  }
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);

/**
 * 429s that waiting a few seconds can't fix: the key is out of credit or past a daily
 * allowance. Retrying them only delays the error.
 */
export const QUOTA_CODES = new Set(["credit_used_up", "daily_limit_reached", "key_spend_limit", "insufficient_quota"]);

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(abortError());
    });
  });
}

function abortError() {
  return Object.assign(new Error("aborted"), { name: "AbortError" });
}

export type ClientOptions = {
  apiKey: string;
  /** e.g. https://libgrandpaai.com/v1 — "/chat/completions" is appended. */
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  /** Shortest wait before retrying a 429 that names no Retry-After (rate limits are per minute). */
  rateLimitBackoffMs?: number;
  fetchImpl?: typeof fetch;
};

/**
 * POSTs a chat completion. Retries network errors, rate limits and 5xx with exponential
 * backoff (honouring Retry-After). Quota errors are not retried. A caller abort
 * propagates as an AbortError.
 */
export async function chatCompletion(body: ChatRequest, signal: AbortSignal, opts: ClientOptions): Promise<ChatResponse> {
  const doFetch = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let attempt = 0;
  for (;;) {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, timeout]),
      });
    } catch (err) {
      if (signal.aborted) throw abortError();
      if (timeout.aborted) throw new ChatTimeoutError();
      if (attempt < opts.maxRetries) {
        await sleep(backoff(attempt++), signal);
        continue;
      }
      throw err;
    }
    if (res.ok) return (await res.json()) as ChatResponse;

    const { message, code } = parseError(await res.text().catch(() => ""));
    const retryable = RETRYABLE.has(res.status) && !(code && QUOTA_CODES.has(code));
    if (retryable && attempt < opts.maxRetries) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 30) * 1000
          : Math.max(backoff(attempt), res.status === 429 ? (opts.rateLimitBackoffMs ?? 0) * 2 ** attempt : 0);
      await sleep(wait, signal);
      attempt++;
      continue;
    }
    throw new ChatApiError(res.status, message, code);
  }
}

function backoff(attempt: number) {
  return Math.min(8000, 500 * 2 ** attempt) + Math.random() * 250;
}

/** Reads the OpenAI-shaped error body: {"error": {"message", "type", "code"}}. */
function parseError(body: string): { message: string; code: string | null } {
  try {
    const data = JSON.parse(body) as { error?: { message?: string; code?: string | number | null; type?: string } | string; detail?: string; message?: string };
    const e = data.error;
    if (typeof e === "string") return { message: e, code: null };
    const code = e?.code != null ? String(e.code) : (e?.type ?? null);
    return { message: e?.message ?? data.detail ?? data.message ?? body.slice(0, 300), code };
  } catch {
    return { message: body.slice(0, 300), code: null };
  }
}

/**
 * Extracts a JSON object from model output. Structured output normally returns bare JSON,
 * but this tolerates a ```json fence or stray text around the object.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through */
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]!.trim());
    } catch {
      /* fall through */
    }
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
  throw new SyntaxError("No JSON object in model output");
}
