import "server-only";
import { env } from "../env";
import { HttpError } from "../http";
import { chatCompletion, type ChatRequest, type ClientOptions } from "./chat-client";
import { mapError, readRewrite, readStructured } from "./output";
import { RESPONSE_SCHEMA } from "./prompt";
import type { ModelSegmentOutput, Provider, RewriteCall } from "./types";

/** Meta's Llama API, through its OpenAI-compatible endpoint (https://api.llama.com/compat/v1). */
export function llamaClientOptions(): ClientOptions {
  return { apiKey: env.llamaApiKey, baseUrl: env.llamaBaseUrl, timeoutMs: 180_000, maxRetries: 2 };
}

export class LlamaProvider implements Provider {
  model: string;

  /** `client` overrides the connection settings (used by tests). */
  constructor(private client: ClientOptions = llamaClientOptions()) {
    this.model = env.llamaModel;
  }

  private async send(call: RewriteCall, body: Omit<ChatRequest, "model" | "messages">) {
    if (!this.client.apiKey) {
      throw new HttpError(503, "ai_unconfigured", "The writing service is not configured yet. Please contact the administrator.");
    }
    return chatCompletion(
      {
        model: this.model,
        messages: [
          { role: "system", content: call.instructions },
          { role: "user", content: call.input },
        ],
        max_completion_tokens: env.llamaMaxOutputTokens,
        ...body,
      },
      call.signal,
      this.client,
    );
  }

  async rewrite(call: RewriteCall): Promise<ModelSegmentOutput[]> {
    try {
      const res = await this.send(call, {
        temperature: 0.5,
        response_format: { type: "json_schema", json_schema: { name: "revision", schema: RESPONSE_SCHEMA as unknown as Record<string, unknown> } },
      });
      return readRewrite(res);
    } catch (err) {
      mapError(err);
    }
  }

  async structured(call: RewriteCall, name: string, schema: Record<string, unknown>): Promise<unknown> {
    try {
      return readStructured(await this.send(call, { temperature: 0.3, response_format: { type: "json_schema", json_schema: { name, schema } } }));
    } catch (err) {
      mapError(err);
    }
  }

  /**
   * The Llama API has no embeddings endpoint, so the embedding-based meaning-drift check
   * is skipped. Meaning is still protected by placeholders and the other verify checks.
   */
  async embed(): Promise<null> {
    return null;
  }
}
