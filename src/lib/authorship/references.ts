// Reference-list checks that need no network: finds the reference list, splits it into
// entries, and cross-checks it against the citations in the text. Pure and client-safe.
import { REFERENCE_HEADING } from "@/lib/text/segment";

export const REFERENCE_LIMITS = { maxEntries: 60, maxEntryChars: 1500, /** Entries per lookup request (Crossref searches take a few seconds each). */ batch: 6 } as const;

export type ReferenceEntry = {
  /** 1-based position in the reference list. */
  number: number;
  text: string;
  doi: string | null;
  year: string | null;
  /** First author's surname (or organisation's first word). */
  author: string | null;
};

export type Citation = { label: string; author: string | null; year: string | null; number: number | null; count: number };

export type CitationReport = {
  style: "author-year" | "numeric" | "none";
  citations: Citation[];
  /** Cited in the text but not found in the reference list. */
  missing: Citation[];
  /** In the reference list but never cited in the text. */
  uncited: ReferenceEntry[];
};

const YEAR = /\b(1[89]\d{2}|20\d{2})[a-z]?\b/;
const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const NAME = "\\p{Lu}[\\p{L}'’\\-]+";
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function cleanDoi(raw: string): string {
  return raw.replace(/[.,;:)\]}>]+$/, "").replace(/\)$/, "");
}

function parseEntry(text: string, number: number): ReferenceEntry {
  const body = text.replace(/^\s*(?:\[\d+\]|\d+[.)]|[-•*▪])\s*/, "");
  const doi = text.match(DOI)?.[1];
  const author = body.match(new RegExp(`^(${NAME})`, "u"))?.[1] ?? null;
  return { number, text: text.trim(), doi: doi ? cleanDoi(doi) : null, year: body.match(YEAR)?.[1] ?? null, author };
}

const NEW_ENTRY = new RegExp(`^(?:\\[\\d+\\]|\\d+[.)]\\s|[-•*▪]\\s|${NAME}(?:,|\\s+(?:\\p{Lu}\\.|&|and\\b)|\\.?\\s*\\())`, "u");

/** The text before the reference list (the part with in-text citations) and the list's entries. */
export function parseReferences(text: string): { body: string; entries: ReferenceEntry[] } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((l) => REFERENCE_HEADING.test(l.trim()));
  if (at < 0) return { body: text, entries: [] };
  const body = lines.slice(0, at).join("\n");
  const raw: string[] = [];
  let blank = true;
  for (const line of lines.slice(at + 1)) {
    const l = line.trim();
    if (!l) {
      blank = true;
      continue;
    }
    if (/^(?:#{1,6}\s*)?(?:appendix|appendices|annex(?:es)?)\b/i.test(l)) break;
    const prev = raw[raw.length - 1];
    const continues = prev !== undefined && !blank && (!NEW_ENTRY.test(l) || !/[.)\d]$|\S\/\S+$/.test(prev));
    if (continues) raw[raw.length - 1] = `${prev} ${l}`;
    else raw.push(l);
    blank = false;
  }
  const entries = raw
    .filter((r) => r.length >= 15 && /\p{L}/u.test(r))
    .slice(0, REFERENCE_LIMITS.maxEntries)
    .map((r, i) => parseEntry(r.slice(0, REFERENCE_LIMITS.maxEntryChars), i + 1));
  return { body, entries };
}

/** Author–year and numeric citations in the body text. */
export function findCitations(body: string): { style: CitationReport["style"]; citations: Citation[] } {
  const found = new Map<string, Citation>();
  const add = (author: string | null, year: string | null, number: number | null, label: string) => {
    const key = number !== null ? `#${number}` : `${fold(author ?? "")}|${year}`;
    const c = found.get(key);
    if (c) c.count++;
    else found.set(key, { label, author, year, number, count: 1 });
  };
  let authorYear = 0;
  // Parenthetical: (Mensah, 2019), (Mensah & Doe, 2019; UNESCO, 2020a), (see Kollie et al., 2018, p. 4)
  for (const m of body.matchAll(/\(([^()]{0,300}?)\)/g)) {
    for (const part of m[1]!.split(";")) {
      const year = part.match(YEAR)?.[0];
      const name = part.replace(/^\s*(?:e\.g\.,?|i\.e\.,?|see(?: also)?|cf\.)\s*/i, "").match(new RegExp(`^\\s*(${NAME})`, "u"))?.[1];
      if (!year || !name || /^(?:Table|Figure|Fig|Chapter|Section|Appendix|Eq|Equation)$/i.test(name)) continue;
      authorYear++;
      add(name, year.slice(0, 4), null, `${part.trim().replace(/,?\s*pp?\.\s*[\d–-]+$/, "")}`);
    }
  }
  // Narrative: Mensah (2019), Kollie et al. (2018), Doe and Roe (2020)
  for (const m of body.matchAll(new RegExp(`(${NAME})(?:\\s+et al\\.?|\\s+(?:and|&)\\s+${NAME})?\\s*\\((1[89]\\d{2}|20\\d{2})[a-z]?\\)`, "gu"))) {
    authorYear++;
    add(m[1]!, m[2]!, null, m[0]);
  }
  // Numeric: [3], [1, 4], [2–5]
  let numeric = 0;
  for (const m of body.matchAll(/\[(\d{1,3}(?:\s*[-–,]\s*\d{1,3})*)\]/g)) {
    for (const piece of m[1]!.split(",")) {
      const [a, b] = piece.split(/[-–]/).map((n) => Number(n.trim()));
      if (!a) continue;
      for (let n = a; n <= Math.min(b ?? a, a + 50); n++) {
        numeric++;
        add(null, null, n, `[${n}]`);
      }
    }
  }
  const style = authorYear === 0 && numeric === 0 ? "none" : numeric > authorYear ? "numeric" : "author-year";
  const citations = [...found.values()].filter((c) => (style === "numeric" ? c.number !== null : c.number === null));
  return { style, citations };
}

function entryMatches(entry: ReferenceEntry, c: Citation): boolean {
  if (!c.author || !c.year) return false;
  const text = fold(entry.text);
  return text.includes(fold(c.author)) && text.includes(c.year);
}

export function crossCheckCitations(text: string): CitationReport & { entries: ReferenceEntry[] } {
  const { body, entries } = parseReferences(text);
  const { style, citations } = findCitations(body);
  if (!entries.length || style === "none") return { style, citations, missing: [], uncited: [], entries };
  if (style === "numeric") {
    const cited = new Set(citations.map((c) => c.number));
    return {
      style,
      citations,
      missing: citations.filter((c) => c.number! > entries.length),
      uncited: entries.filter((e) => !cited.has(e.number)),
      entries,
    };
  }
  return {
    style,
    citations,
    missing: citations.filter((c) => !entries.some((e) => entryMatches(e, c))),
    uncited: entries.filter((e) => !citations.some((c) => entryMatches(e, c))),
    entries,
  };
}

/* ── Title comparison (used with Crossref results) ───────────────────── */

const SMALL = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "their", "about", "among", "between", "through", "under", "using", "case", "study"]);

export function titleWords(s: string): string[] {
  return [...new Set(fold(s).match(/\p{L}[\p{L}\p{N}]{3,}/gu) ?? [])].filter((w) => !SMALL.has(w));
}

/** Share (0–1) of a work's title words that appear in the reference text. */
export function titleOverlap(title: string, reference: string): number {
  const want = titleWords(title);
  if (!want.length) return 0;
  const have = new Set(titleWords(reference));
  return want.filter((w) => have.has(w)).length / want.length;
}

/** The title part of a reference, when it can be found (quoted, or APA-style after the year). */
export function guessTitle(reference: string): string | null {
  const quoted = reference.match(/[“"]([^”"]{8,300})[”"]/)?.[1];
  if (quoted) return quoted;
  const afterYear = reference.match(/\(?(?:1[89]\d{2}|20\d{2})[a-z]?(?:,[^)]{0,20})?\)?\.\s+(.{8,300}?)[.?!](?:\s|$)/)?.[1];
  return afterYear && !/^https?:|^doi/i.test(afterYear) ? afterYear : null;
}

/**
 * Whether a database record is the work this reference describes: the record's title
 * words must be in the reference, and the reference's own title words in the record's
 * title (so a short record like "West Africa" doesn't match every West African paper).
 */
export function sameWork(recordTitle: string, reference: string, threshold: number): boolean {
  if (titleOverlap(recordTitle, reference) < threshold) return false;
  const own = guessTitle(reference);
  return own ? titleOverlap(own, recordTitle) >= 0.6 : titleWords(recordTitle).length >= 3;
}
