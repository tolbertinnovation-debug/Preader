import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { checkReferences } from "@/lib/authorship/crossref";
import { REFERENCE_LIMITS, cleanDoi } from "@/lib/authorship/references";
import { env } from "@/lib/env";
import { assertSameOrigin, json, parseJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { route } from "@/lib/route";

export const runtime = "nodejs";
export const maxDuration = 60;

const Entry = z.object({
  text: z.string().trim().min(1).max(REFERENCE_LIMITS.maxEntryChars),
  doi: z.string().trim().max(300).regex(/^10\.\d{4,9}\/\S+$/).nullable().default(null),
  year: z.string().regex(/^\d{4}$/).nullable().default(null),
});
const Body = z.object({ entries: z.array(Entry).min(1, "There are no references to check.").max(REFERENCE_LIMITS.batch, `Send up to ${REFERENCE_LIMITS.batch} references at a time.`) });

/** Looks up reference-list entries in Crossref. Only the reference text is sent; nothing is stored. */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireUser();
  await rateLimit(`refs:${user.id}`, 20, 60, "Please wait a minute before checking more references.");
  const { entries } = await parseJson(req, Body, 100_000);
  const results = await checkReferences(
    entries.map((e) => ({ ...e, doi: e.doi ? cleanDoi(e.doi) : null })),
    { mailto: env.crossrefMailto, signal: req.signal, // Crossref's public pool allows one request at a time; with a contact address, three.
    concurrency: env.crossrefMailto ? 3 : 1, deadlineMs: 45_000 },
  );
  return json({ results }, { headers: { "Cache-Control": "no-store" } });
});
