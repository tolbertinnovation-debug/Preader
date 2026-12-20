import "server-only";
import { env } from "../env";
import { HttpError } from "../http";
import { GrandpaProvider } from "./grandpa";
import { LlamaProvider } from "./llama";
import type { Provider, RewriteCall } from "./types";

export { IncompleteError, type ModelSegmentOutput, type Provider } from "./types";
export { mapError, parseOutput } from "./output";
export { GrandpaProvider } from "./grandpa";
export { LlamaProvider } from "./llama";

/** The AI provider chosen by AI_PROVIDER (see env.aiProvider): Grandpa AI, Meta's Llama API or the dev mock. */
export async function getProvider(): Promise<Provider> {
  switch (env.aiProvider) {
    case "mock": {
      const { MockProvider } = await import("./mock");
      return new MockProvider();
    }
    case "grandpa":
      return new GrandpaProvider();
    case "llama":
      return new LlamaProvider();
  }
}

/** Structured JSON call for editorial feedback (used by the Editor), on the configured provider. */
export async function requestStructured(call: RewriteCall, name: string, schema: Record<string, unknown>): Promise<unknown> {
  const provider = await getProvider();
  if (!provider.structured) {
    throw new HttpError(503, "ai_unconfigured", "The Editor needs a live AI provider. Set AI_PROVIDER to grandpa or llama.");
  }
  return provider.structured(call, name, schema);
}
