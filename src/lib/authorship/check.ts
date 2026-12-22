// Authorship check: finds passages a researcher should look at again because they
// may not be their own writing, and says why. Pure and client-safe: it runs in the
// browser, so the paper never leaves the writer's device for this step.
//
// It never produces a score or a verdict. Each flag carries plain reasons, and the
// writer decides: keep it (it's theirs), rewrite it themselves, or delete it.
import { ARTIFACTS, disguisedCharacters } from "@/lib/detect/text-signals";
import { findCliches } from "@/lib/text/cliches";
import { splitSentences } from "@/lib/text/readability";
import { REFERENCE_HEADING, isHeading, looksStructured } from "@/lib/text/segment";
import { AMERICAN, BRITISH, type VoiceProfile } from "@/lib/text/voice";
import { countWords, words as tokenize } from "@/lib/text/words";

export const AUTHORSHIP_LIMITS = {
  maxChars: 120_000,
  /** Pastes shorter than this (a word, a name, a number) are ordinary editing. */
  minPasteChars: 40,
  maxPastes: 200,
  maxPasteChars: 20_000,
  /** Paragraphs shorter than this are too short to compare with the writer's voice. */
  minVoiceWords: 50,
} as const;

export type Strength = "strong" | "moderate" | "weak";
export type ReasonKind = "pasted" | "artifact" | "hidden" | "voice" | "phrases";
export type Reason = { kind: ReasonKind; strength: Strength; title: string; detail: string };
export type MarkKind = "pasted" | "artifact" | "hidden" | "phrase";
/** A highlighted span, in offsets within the paragraph. */
export type Mark = { start: number; end: number; kind: MarkKind; note: string };
export type Level = "check" | "note" | "clear";

export type Block = { start: number; end: number; text: string; kind: "text" | "heading" | "preserved" };
export type ParagraphCheck = {
  /** 1-based position among all blocks, as the writer sees them. */
  number: number;
  key: string;
  start: number;
  end: number;
  text: string;
  words: number;
  level: Level;
  reasons: Reason[];
  marks: Mark[];
  questions: string[];
};

/** Something pasted into the paper after the writer's starting draft. */
export type PasteEvent = { at: string; text: string };

export type CheckOptions = {
  voice?: VoiceProfile | null;
  pastes?: PasteEvent[];
  formatTime?: (iso: string) => string;
};

export type AuthorshipResult = {
  paragraphs: ParagraphCheck[];
  words: number;
  /** Prose paragraphs that were checked (headings, tables and references are skipped). */
  checked: number;
};

/** Short, stable key for a paragraph's wording (whitespace-insensitive). */
export function paragraphKey(text: string): string {
  const s = collapse(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}-${s.length.toString(36)}`;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Splits a document into blocks separated by blank lines, keeping their offsets in
 * the original text so a passage can be replaced or deleted in place. Everything from
 * a References heading onwards is "preserved" (not prose to check).
 */
export function splitBlocks(text: string): Block[] {
  const out: Block[] = [];
  let inReferences = false;
  for (const m of text.matchAll(/\S[\s\S]*?(?=\n[ \t]*\n|$)/g)) {
    const raw = m[0].trimEnd();
    const start = m.index!;
    const firstLine = raw.split("\n")[0]!.trim();
    if (REFERENCE_HEADING.test(firstLine)) inReferences = true;
    const kind = inReferences || looksStructured(raw) ? "preserved" : isHeading(raw) ? "heading" : "text";
    out.push({ start, end: start + raw.length, text: raw, kind });
  }
  return out;
}

/** Replaces (or, with an empty replacement, removes) the text between `start` and `end`. */
export function replaceRange(text: string, start: number, end: number, replacement: string): string {
  const next = replacement.trim();
  if (next) return text.slice(0, start) + next + text.slice(end);
  const before = text.slice(0, start).replace(/\s+$/, "");
  const after = text.slice(end).replace(/^\s+/, "");
  return before && after ? `${before}\n\n${after}` : before || after;
}

/* ── Reasons ─────────────────────────────────────────────────────────── */

const QUESTIONS: Record<ReasonKind, string[]> = {
  pasted: [
    "Where did this text come from? If it's from your own notes or an earlier draft, mark it as yours.",
    "If it came from a chatbot or another writer, what point did you need to make here? Write it in one or two sentences of your own.",
  ],
  artifact: ["Delete the chatbot wording first. Then: what does this paragraph need to tell your reader that they don't know yet?"],
  hidden: ["Was this copied from somewhere? Retype it in your own words rather than copying it."],
  voice: [
    "How would you explain this to a colleague in your department, out loud?",
    "Which sentence is longest? Can you say it in two shorter ones?",
  ],
  phrases: ["Which finding, number or source supports this paragraph? Name it instead of the general phrase."],
};

const GENERAL_QUESTION = "What did you actually find, see or argue here? Start from that.";

function pasteMarks(paragraph: string, pastes: PasteEvent[]): { marks: Mark[]; at: string | null; share: number } {
  // Compare sentence by sentence, so a paste that was later edited a little still
  // matches in the sentences that weren't changed.
  const norm = paragraph.replace(/\s+/g, " ");
  const marks: Mark[] = [];
  let latest: string | null = null;
  for (const p of pastes) {
    for (const sentence of splitSentences(p.text)) {
      const needle = collapse(sentence);
      if (needle.length < 30) continue;
      const at = norm.indexOf(needle);
      if (at < 0) continue;
      const span = mapSpan(paragraph, at, needle.length);
      if (span && !marks.some((m) => m.start < span.end && span.start < m.end)) {
        marks.push({ ...span, kind: "pasted", note: "Pasted in" });
        if (!latest || p.at > latest) latest = p.at;
      }
    }
  }
  const covered = marks.reduce((n, m) => n + (m.end - m.start), 0);
  return { marks, at: latest, share: paragraph.length ? covered / paragraph.length : 0 };
}

/** Maps an offset in the whitespace-collapsed paragraph back to the original. */
function mapSpan(text: string, at: number, length: number): { start: number; end: number } | null {
  const map: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < text.length; i++) {
    const space = /\s/.test(text[i]!);
    if (space && prevSpace) continue;
    map.push(i);
    prevSpace = space;
  }
  const start = map[at];
  const last = map[at + length - 1];
  return start === undefined || last === undefined ? null : { start, end: last + 1 };
}

function voiceFindings(text: string, voice: VoiceProfile): string[] {
  const found: string[] = [];
  const wordCount = countWords(text);
  if (wordCount < AUTHORSHIP_LIMITS.minVoiceWords) return found;
  const lengths = splitSentences(text).map((s) => tokenize(s).length).filter((n) => n > 0);
  if (lengths.length >= 3) {
    const avg = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const range = `${voice.rhythm.p25}–${voice.rhythm.p75}`;
    if (avg > Math.max(voice.rhythm.p75 * 1.35, voice.rhythm.avg + 8)) {
      found.push(`Sentences here average ${Math.round(avg)} words; in your own writing most are ${range} words.`);
    } else if (voice.rhythm.avg >= 14 && avg < Math.min(voice.rhythm.p25 * 0.7, voice.rhythm.avg - 8)) {
      found.push(`Sentences here average ${Math.round(avg)} words, much shorter than your usual ${range}.`);
    }
  }
  const brit = text.match(BRITISH)?.length ?? 0;
  const amer = text.match(AMERICAN)?.length ?? 0;
  if (voice.spelling === "british" && amer && !brit) {
    found.push(`American spelling (“${text.match(AMERICAN)![0]}”), but you normally use British spelling.`);
  } else if (voice.spelling === "american" && brit && !amer) {
    found.push(`British spelling (“${text.match(BRITISH)![0]}”), but you normally use American spelling.`);
  }
  if (voice.words >= 300) {
    const dashes = text.match(/—/g)?.length ?? 0;
    if (dashes >= 2 && voice.punctuation.dashes < 1) found.push(`${dashes} long dashes (—), which you rarely use.`);
    const semis = text.match(/;/g)?.length ?? 0;
    if (semis >= 2 && voice.punctuation.semicolons === 0) found.push(`${semis} semicolons, which you don't use in your own writing.`);
  }
  return found;
}

const unique = <T,>(xs: T[]) => [...new Set(xs)];

export function checkParagraph(text: string, opts: CheckOptions = {}): Pick<ParagraphCheck, "level" | "reasons" | "marks" | "questions"> {
  const reasons: Reason[] = [];
  const marks: Mark[] = [];
  const fmt = opts.formatTime ?? ((iso: string) => iso.slice(0, 16).replace("T", " "));

  const pasted = pasteMarks(text, opts.pastes ?? []);
  if (pasted.marks.length && pasted.at) {
    marks.push(...pasted.marks);
    const share = Math.round(pasted.share * 100);
    reasons.push({
      kind: "pasted",
      strength: "moderate",
      title: "Pasted in",
      detail:
        share >= 90
          ? `This paragraph was pasted in on ${fmt(pasted.at)} and hasn't been changed since.`
          : `About ${Math.max(5, share)}% of this paragraph was pasted in on ${fmt(pasted.at)} and is unchanged.`,
    });
  }

  const artifacts: string[] = [];
  for (const { re, note } of ARTIFACTS) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      const lead = m[0].length - m[0].trimStart().length;
      marks.push({ start: m.index! + lead, end: m.index! + m[0].length, kind: "artifact", note });
      artifacts.push(note.toLowerCase());
    }
  }
  if (artifacts.length) {
    reasons.push({
      kind: "artifact",
      strength: "strong",
      title: "Leftover chatbot wording",
      detail: `Contains text that chatbots add to their replies (${unique(artifacts).join(", ")}). Unless you are quoting a chatbot, this was pasted from one.`,
    });
  }

  const { hidden, homoglyphs } = disguisedCharacters(text);
  for (const m of hidden) marks.push({ start: m.index!, end: m.index! + m[0].length, kind: "hidden", note: "Invisible character" });
  for (const m of homoglyphs) marks.push({ start: m.index!, end: m.index! + m[0].length, kind: "hidden", note: "Look-alike letter from another alphabet" });
  if (hidden.length || homoglyphs.length) {
    reasons.push({
      kind: "hidden",
      strength: "moderate",
      title: "Hidden or disguised characters",
      detail: `Contains ${hidden.length + homoglyphs.length} invisible or look-alike character${hidden.length + homoglyphs.length === 1 ? "" : "s"}. These usually come from copying text between apps, and some tools add them to get past AI detectors.`,
    });
  }

  const phrases = findCliches(text);
  for (const p of phrases) marks.push({ start: p.index, end: p.index + p.length, kind: "phrase", note: "Stock phrase" });
  const wordCount = countWords(text);
  if (phrases.length >= 3 || (phrases.length >= 2 && (phrases.length * 100) / Math.max(1, wordCount) >= 2.5)) {
    const list = unique(phrases.map((p) => p.phrase.replace(/,$/, "")));
    reasons.push({
      kind: "phrases",
      strength: "weak",
      title: "Several stock phrases",
      detail: `Uses ${phrases.length} stock phrases (“${list.slice(0, 4).join("”, “")}”). AI text leans on these, but so does much formal writing, so this alone means little.`,
    });
  }

  if (opts.voice) {
    const findings = voiceFindings(text, opts.voice);
    if (findings.length) {
      reasons.push({
        kind: "voice",
        strength: findings.length >= 2 ? "moderate" : "weak",
        title: "Doesn't sound like your own writing",
        detail: findings.join(" "),
      });
    }
  }

  const order: Record<Strength, number> = { strong: 0, moderate: 1, weak: 2 };
  reasons.sort((a, b) => order[a.strength] - order[b.strength]);
  const weak = reasons.filter((r) => r.strength === "weak").length;
  const level: Level = reasons.some((r) => r.strength !== "weak") || weak >= 2 ? "check" : weak ? "note" : "clear";
  marks.sort((a, b) => a.start - b.start || b.end - a.end);

  const questions = level === "clear" ? [] : unique([GENERAL_QUESTION, ...reasons.flatMap((r) => QUESTIONS[r.kind])]).slice(0, 4);
  if (reasons.some((r) => r.kind === "phrases") && phrases[0]) {
    questions.splice(1, 0, `What exactly do you mean by “${phrases[0].phrase.replace(/,$/, "")}”? Say the specific thing instead.`);
  }
  return { level, reasons, marks, questions: questions.slice(0, 4) };
}

export function checkAuthorship(text: string, opts: CheckOptions = {}): AuthorshipResult {
  const blocks = splitBlocks(text);
  const paragraphs: ParagraphCheck[] = [];
  blocks.forEach((b, i) => {
    if (b.kind !== "text") return;
    paragraphs.push({ number: i + 1, key: paragraphKey(b.text), start: b.start, end: b.end, text: b.text, words: countWords(b.text), ...checkParagraph(b.text, opts) });
  });
  return { paragraphs, words: countWords(text), checked: paragraphs.length };
}
