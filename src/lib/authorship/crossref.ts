// Checks reference-list entries against Crossref (and doi.org for DOIs registered
// elsewhere). It never calls a reference fake: many real sources, including books,
// reports, theses and African journals, are not in Crossref. It says what it found.
import { sameWork, titleOverlap } from "./references";

export type RefStatus = "verified" | "mismatch" | "doi_not_found" | "found" | "not_found" | "error";
export type RefMatch = { title: string; year: string | null; doi: string | null };
export type RefResult = { status: RefStatus; detail: string; match: RefMatch | null };

export type LookupOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Contact address for Crossref's "polite" pool. Optional; never the user's own. */
  mailto?: string;
  signal?: AbortSignal;
};

const CROSSREF = "https://api.crossref.org/works";
const HEADERS = { Accept: "application/json", "User-Agent": "PanPen/1.0 (reference check; https://preader-olive.vercel.app)" };

type Work = { DOI?: string; title?: string[]; issued?: { "date-parts"?: (number | null)[][] }; published?: { "date-parts"?: (number | null)[][] } };

const workYear = (w: Work) => {
  const y = (w.issued ?? w.published)?.["date-parts"]?.[0]?.[0];
  return y ? String(y) : null;
};
const asMatch = (w: Work): RefMatch => ({ title: w.title?.[0]?.trim() ?? "", year: workYear(w), doi: w.DOI ?? null });

async function getJson(url: string, opts: LookupOptions): Promise<{ status: number; body: unknown }> {
  // Crossref allows only a few requests at once; when it says "slow down", wait briefly and retry.
  for (let attempt = 0; ; attempt++) {
    const signals = [AbortSignal.timeout(opts.timeoutMs ?? 12_000), ...(opts.signal ? [opts.signal] : [])];
    const res = await (opts.fetchImpl ?? fetch)(url, { headers: HEADERS, signal: AbortSignal.any(signals) });
    if ((res.status === 429 || res.status === 503) && attempt < 2) {
      const after = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Math.min(3000, after > 0 ? after * 1000 : 800 * (attempt + 1))));
      continue;
    }
    const body = res.ok ? await res.json().catch(() => null) : null;
    return { status: res.status, body };
  }
}

const withMailto = (url: string, opts: LookupOptions) => (opts.mailto ? `${url}${url.includes("?") ? "&" : "?"}mailto=${encodeURIComponent(opts.mailto)}` : url);

async function byDoi(doi: string, reference: string, year: string | null, opts: LookupOptions): Promise<RefResult> {
  const { status, body } = await getJson(withMailto(`${CROSSREF}/${encodeURIComponent(doi)}`, opts), opts);
  if (status === 200 && body && typeof body === "object" && "message" in body) {
    const match = asMatch((body as { message: Work }).message);
    if (!match.title) return { status: "verified", detail: "This DOI exists in Crossref.", match };
    if (sameWork(match.title, reference, 0.6)) {
      const yearNote = year && match.year && Math.abs(Number(year) - Number(match.year)) > 1 ? ` Crossref gives the year as ${match.year}, not ${year}.` : "";
      return { status: "verified", detail: `The DOI matches this work.${yearNote}`, match };
    }
    return {
      status: "mismatch",
      detail: `This DOI belongs to a different work: “${match.title}”${match.year ? ` (${match.year})` : ""}. Check the DOI against the source you read. A real-looking DOI for the wrong paper is a common mistake in AI-written reference lists.`,
      match,
    };
  }
  if (status === 404) {
    // Not in Crossref: it may be registered with another agency (DataCite, mEDRA, ...).
    const handle = await getJson(`https://doi.org/api/handles/${encodeURIComponent(doi)}`, opts).catch(() => null);
    const code = handle?.body && typeof handle.body === "object" ? (handle.body as { responseCode?: number }).responseCode : undefined;
    if (code === 1) return { status: "found", detail: "This DOI exists, but it isn't in Crossref, so PanPen couldn't compare its title. Open it to check.", match: { title: "", year: null, doi } };
    if (handle && (handle.status === 404 || code === 100)) {
      return { status: "doi_not_found", detail: "This DOI doesn't exist. Find the source you actually read and copy its DOI again, or remove the reference. Invented DOIs are a common sign of an AI-written reference list.", match: null };
    }
    throw new Error("doi.org unavailable");
  }
  if (status === 400) return { status: "doi_not_found", detail: "This DOI isn't valid. Check it was copied correctly.", match: null };
  throw new Error(`crossref ${status}`);
}

async function bySearch(reference: string, year: string | null, opts: LookupOptions): Promise<RefResult> {
  const q = new URLSearchParams({ "query.bibliographic": reference.slice(0, 300), rows: "3", select: "DOI,title,issued,published" });
  const { status, body } = await getJson(withMailto(`${CROSSREF}?${q}`, opts), opts);
  if (status !== 200) throw new Error(`crossref ${status}`);
  const items = ((body as { message?: { items?: Work[] } } | null)?.message?.items ?? []).map(asMatch).filter((m) => m.title);
  const best = items
    .map((m) => ({ m, overlap: titleOverlap(m.title, reference) }))
    .filter(({ m }) => sameWork(m.title, reference, 0.75) && (!year || !m.year || Math.abs(Number(year) - Number(m.year)) <= 1))
    .sort((a, b) => b.overlap - a.overlap)[0];
  if (best) return { status: "found", detail: `Found in Crossref${best.m.doi ? ", with a DOI you could add" : ""}.`, match: best.m };
  const otherYear = items.find((m) => m.year && sameWork(m.title, reference, 0.9));
  return {
    status: "not_found",
    detail: otherYear
      ? `Crossref has a work with this title from ${otherYear.year}, not ${year}. It may be a later copy or edition, so check the year against the source you read.`
      : "No matching record in Crossref. Books, reports, theses and many African journals aren't listed there, so check this one by hand against the source you read.",
    match: null,
  };
}

export async function checkReference(entry: { text: string; doi: string | null; year: string | null }, opts: LookupOptions = {}): Promise<RefResult> {
  try {
    return entry.doi ? await byDoi(entry.doi, entry.text, entry.year, opts) : await bySearch(entry.text, entry.year, opts);
  } catch {
    return { status: "error", detail: "Couldn't reach the reference database just now. Try again in a minute.", match: null };
  }
}

/** Checks entries a few at a time, stopping new lookups once the deadline passes. */
export async function checkReferences<T extends { text: string; doi: string | null; year: string | null }>(
  entries: T[],
  opts: LookupOptions & { concurrency?: number; deadlineMs?: number } = {},
): Promise<RefResult[]> {
  const results: RefResult[] = new Array(entries.length);
  const stopAt = Date.now() + (opts.deadlineMs ?? 45_000);
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const i = next++;
      results[i] =
        Date.now() > stopAt
          ? { status: "error", detail: "Not checked: the time limit was reached. Run the check again for the rest.", match: null }
          : await checkReference(entries[i]!, opts);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 1, entries.length) }, worker));
  return results;
}
