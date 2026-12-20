import "server-only";
import { env } from "../env";
import { HttpError } from "../http";
import { chatCompletion, type ChatMessage, type ClientOptions } from "./chat-client";
import { mapError, readRewrite, readStructured } from "./output";
import { RESPONSE_SCHEMA } from "./prompt";
import type { ModelSegmentOutput, Provider, RewriteCall } from "./types";

/**
 * Grandpa AI (Tolbert Innovation Hub), https://libgrandpaai.com/developers.html
 *
 * PanPen always uses Grandpa's "code" mode. It answers as a careful professional with no
 * persona or proverbs, which suits an editor that must return the author's words, not
 * Grandpa's. Its limits also fit PanPen's prompts (instructions with a voice sample run to
 * about 15,000 characters, more than chat mode's 8,000 per message).
 */
export const GRANDPA_MODEL = "grandpa-ai";

/** Code-mode limits from the developer docs. */
export const GRANDPA_LIMITS = { messageChars: 32_000, totalChars: 96_000, messages: 80, maxTokens: 8_192 } as const;

/** Leaves room for the "part i of n" note on each chunk. */
const CHUNK_CHARS = GRANDPA_LIMITS.messageChars - 400;

export function grandpaClientOptions(): ClientOptions {
  // One key is shared by every PanPen user and allows 20 requests a minute, so rate limits
  // are waited out (from 5 s, doubling) rather than failing the user's rewrite at once.
  return { apiKey: env.grandpaApiKey, baseUrl: env.grandpaBaseUrl, timeoutMs: 180_000, maxRetries: 3, rateLimitBackoffMs: 5_000 };
}

/** Grandpa has no response-format option, so the schema goes in the instructions. */
export function jsonInstruction(schema: Record<string, unknown>): string {
  return `\n\n# Response format\nRespond with ONLY a JSON object, with no code fences and no other text, matching this JSON schema:\n${JSON.stringify(schema)}`;
}

/** Splits text at whitespace into pieces of at most `max` characters. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    const nl = rest.lastIndexOf("\n", max);
    if (nl > cut) cut = nl;
    if (cut < max * 0.5) cut = max; // no good break: hard cut rather than tiny pieces
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

/**
 * Builds the messages: PanPen's instructions as the system message, then the input. Input
 * longer than one message allows is sent as consecutive parts.
 */
export function grandpaMessages(instructions: string, input: string): ChatMessage[] {
  if (instructions.length > GRANDPA_LIMITS.messageChars) {
    throw new HttpError(413, "ai_too_long", "Your writing sample and settings are too long to send together. Try a shorter writing sample.");
  }
  const chunks = input.length > GRANDPA_LIMITS.messageChars ? splitText(input, CHUNK_CHARS) : [input];
  const user: ChatMessage[] = chunks.map((content, i) => ({
    role: "user",
    content:
      chunks.length === 1
        ? content
        : `[Part ${i + 1} of ${chunks.length} of the input.${i + 1 < chunks.length ? " It continues in the next message; do not answer yet." : " This is the last part: now answer, treating all parts as one continuous input."}]\n${content}`,
  }));
  const messages: ChatMessage[] = [{ role: "system", content: instructions }, ...user];
  const total = messages.reduce((n, m) => n + m.content.length, 0);
  if (total > GRANDPA_LIMITS.totalChars || messages.length > GRANDPA_LIMITS.messages) {
    throw new HttpError(413, "ai_too_long", "That passage is too long to process at once. Try splitting it into sections.");
  }
  return messages;
}

export class GrandpaProvider implements Provider {
  model = GRANDPA_MODEL;
  /** Keeps one user's rewrite well inside the key's 20 requests a minute. */
  maxConcurrency = 2;

  /** `client` overrides the connection settings (used by tests). */
  constructor(private client: ClientOptions = grandpaClientOptions()) {}

  private async send(call: RewriteCall, schema: Record<string, unknown>, temperature: number) {
    if (!this.client.apiKey) {
      throw new HttpError(503, "ai_unconfigured", "The writing service is not configured yet. Please contact the administrator.");
    }
    return chatCompletion(
      {
        model: GRANDPA_MODEL,
        messages: grandpaMessages(call.instructions + jsonInstruction(schema), call.input),
        max_tokens: env.grandpaMaxOutputTokens,
        temperature,
        // Always English: the variety (e.g. Liberian English) is a writing style that PanPen's
        // instructions control. Grandpa's "liberian-english" reply language must not override it.
        grandpa: { mode: "code", language: "english" },
      },
      call.signal,
      this.client,
    );
  }

  async rewrite(call: RewriteCall): Promise<ModelSegmentOutput[]> {
    try {
      return readRewrite(await this.send(call, RESPONSE_SCHEMA as unknown as Record<string, unknown>, 0.4));
    } catch (err) {
      mapError(err);
    }
  }

  async structured(call: RewriteCall, name: string, schema: Record<string, unknown>): Promise<unknown> {
    try {
      return readStructured(await this.send(call, { title: name, ...schema }, 0.3));
    } catch (err) {
      mapError(err);
    }
  }

  /** Grandpa offers no embeddings, so the advisory embedding drift check is skipped. */
  async embed(): Promise<null> {
    return null;
  }
}
