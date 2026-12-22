import type { Metadata } from "next";
import { AuthorshipCheck } from "@/components/authorship/AuthorshipCheck";
import { requireUser } from "@/lib/auth/session";
import { tryDecrypt } from "@/lib/crypto";
import { queryOne } from "@/lib/db";
import { buildVoiceProfile } from "@/lib/text/voice";

export const metadata: Metadata = { title: "Authorship Check" };

export default async function AuthorshipPage() {
  const user = await requireUser();
  const row = await queryOne<{ voice_sample_enc: string | null }>("SELECT voice_sample_enc FROM users WHERE id = $1", [user.id]);
  const sample = tryDecrypt(row?.voice_sample_enc);
  // Only the measured profile goes to the browser, not the sample itself.
  return <AuthorshipCheck userId={user.id} savedVoice={sample ? buildVoiceProfile(sample) : null} />;
}
