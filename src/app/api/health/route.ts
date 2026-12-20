import { resolveDatabaseUrl } from "@/lib/db-url";
import { deriveEncryptionKey } from "@/lib/encryption-key";
import { queryOne } from "@/lib/db";
import { gptZeroConfigured, sightengineConfigured } from "@/lib/detect/providers";
import { emailConfigured } from "@/lib/email/send";
import { env } from "@/lib/env";
import { json } from "@/lib/http";

type Status = "ok" | "missing" | "invalid" | "unreachable" | "not set up";

/**
 * Setup checklist for whoever deploys PanPen. Reports only whether each piece is
 * configured — never any value, secret or error detail.
 */
export async function GET() {
  const checks: Record<string, Status> = {};

  if (!resolveDatabaseUrl()) {
    checks.database = "missing";
  } else {
    try {
      await queryOne("SELECT 1");
      checks.database = "ok";
      const row = await queryOne<{ ready: boolean }>("SELECT to_regclass('public.users') IS NOT NULL AS ready");
      checks.tables = row?.ready ? "ok" : "not set up";
    } catch {
      checks.database = "unreachable";
    }
  }

  const key = process.env.ENCRYPTION_KEY;
  checks.encryptionKey = !key ? "missing" : deriveEncryptionKey(key) ? "ok" : "invalid";
  // Which AI provider is in use, and whether its key is set. Mock is refused in production
  // unless explicitly allowed, which reports as a missing key.
  let provider: string;
  try {
    provider = env.aiProvider;
  } catch {
    provider = "mock (not allowed in production)";
  }
  const providerKey = provider === "grandpa" ? process.env.GRANDPA_API_KEY : provider === "llama" ? process.env.LLAMA_API_KEY : provider === "mock" ? "mock" : "";
  checks.aiKey = providerKey ? "ok" : "missing";
  checks.email = emailConfigured() ? "ok" : "not set up";
  // Optional AI-detection models. Without them the detector still checks Content Credentials,
  // metadata and writing patterns, but returns no likelihood score.
  checks.textDetector = gptZeroConfigured() ? "ok" : "not set up";
  checks.imageDetector = sightengineConfigured() ? "ok" : "not set up";

  const required = ["database", "tables", "encryptionKey", "aiKey"];
  const ok = required.every((k) => checks[k] === "ok");
  return json({ ok, aiProvider: provider, checks }, { status: ok ? 200 : 503 });
}
