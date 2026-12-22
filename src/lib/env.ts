import "server-only";
import { resolveAppUrl, resolveDatabaseUrl } from "./db-url";

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === "production";

export type AiProvider = "grandpa" | "llama" | "mock";

export const env = {
  isProd,
  get databaseUrl() {
    const url = resolveDatabaseUrl();
    if (!url) throw new Error("Missing database connection: set DATABASE_URL");
    return url;
  },
  /** Grandpa AI (Tolbert Innovation Hub), OpenAI-compatible endpoint. */
  get grandpaApiKey() {
    return process.env.GRANDPA_API_KEY ?? "";
  },
  grandpaBaseUrl: process.env.GRANDPA_BASE_URL || "https://libgrandpaai.com/v1",
  /** Output tokens per batch; Grandpa's code mode allows up to 8,192. */
  grandpaMaxOutputTokens: Math.min(int("GRANDPA_MAX_OUTPUT_TOKENS", 4096), 8192),
  get llamaApiKey() {
    return process.env.LLAMA_API_KEY ?? "";
  },
  /** Meta Llama API, OpenAI-compatible endpoint. */
  llamaBaseUrl: process.env.LLAMA_BASE_URL || "https://api.llama.com/compat/v1",
  get encryptionKey() {
    return required("ENCRYPTION_KEY");
  },
  appUrl: resolveAppUrl(),
  /** Llama rewriting model. Llama 4 Maverick is the strongest Llama API model for writing. */
  llamaModel: process.env.LLAMA_MODEL || "Llama-4-Maverick-17B-128E-Instruct-FP8",
  llamaMaxOutputTokens: int("LLAMA_MAX_OUTPUT_TOKENS", 4096),
  /** Embedding meaning check: only the dev mock provides embeddings (Grandpa and Llama have none). */
  meaningCheck: process.env.MEANING_CHECK !== "false",
  imageDailyLimit: int("IMAGE_DAILY_LIMIT", 10),
  imagesPerMinute: int("IMAGES_PER_MINUTE", 3),
  maxWordsPerRequest: int("MAX_WORDS_PER_REQUEST", 8000),
  dailyWordLimit: int("DAILY_WORD_LIMIT", 50000),
  rewritesPerMinute: int("REWRITES_PER_MINUTE", 8),
  detectDailyLimit: int("DETECT_DAILY_LIMIT", 60),
  detectPerMinute: int("DETECT_PER_MINUTE", 8),
  /** Vercel caps request bodies at 4.5 MB, so uploads stay at 4 MB there whatever is configured. */
  detectMaxImageBytes: Math.min(int("DETECT_MAX_IMAGE_MB", 4), process.env.VERCEL ? 4 : 25) * 1024 * 1024,
  allowSignups: process.env.ALLOW_SIGNUPS !== "false",
  /** Optional contact address sent to Crossref by the reference check (its "polite" pool). */
  crossrefMailto: process.env.CROSSREF_MAILTO?.trim() || undefined,
  /**
   * AI_PROVIDER: "grandpa", "llama" or "mock". When unset (or unrecognised), Grandpa AI is
   * used if GRANDPA_API_KEY is set, otherwise Meta's Llama API.
   */
  get aiProvider(): AiProvider {
    const raw = (process.env.AI_PROVIDER ?? "").trim().toLowerCase();
    const p: AiProvider = raw === "mock" || raw === "grandpa" || raw === "llama" ? raw : process.env.GRANDPA_API_KEY ? "grandpa" : "llama";
    if (p === "mock" && isProd && process.env.ALLOW_MOCK_IN_PRODUCTION !== "true") {
      throw new Error("AI_PROVIDER=mock is not allowed in production");
    }
    return p;
  },
};
