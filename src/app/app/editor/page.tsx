import type { Metadata } from "next";
import { AuthenticEditor } from "@/components/editor/AuthenticEditor";
import { aiCredit } from "@/lib/ai/credit";
import { GRANDPA_MODEL } from "@/lib/ai/grandpa";
import { requireUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { EDITOR_MAX_WORDS } from "@/lib/editor/review";

export const metadata: Metadata = { title: "Authentic Writing Editor" };

export default async function EditorPage() {
  const user = await requireUser();
  let credit: string | null = null;
  try {
    credit = aiCredit(env.aiProvider === "grandpa" ? GRANDPA_MODEL : env.aiProvider === "llama" ? env.llamaModel : null);
  } catch {
    /* provider misconfigured: the editor reports it when used */
  }
  return <AuthenticEditor hasVoiceSample={user.hasVoiceSample} maxWords={Math.min(EDITOR_MAX_WORDS, env.maxWordsPerRequest)} aiCredit={credit} />;
}
