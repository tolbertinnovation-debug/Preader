// AI-use disclosure statement and the downloadable authorship report. Pure text
// templates: no AI writes any of this.
import type { RefResult } from "./crossref";
import type { AuthorshipResult } from "./check";
import type { CitationReport, ReferenceEntry } from "./references";

export const AI_USES = [
  { id: "none", label: "I did not use AI tools", phrase: "" },
  { id: "grammar", label: "Checking grammar, spelling or punctuation", phrase: "checking grammar, spelling and punctuation" },
  { id: "wording", label: "Improving the wording of my own drafts", phrase: "improving the wording of drafts I wrote" },
  { id: "translation", label: "Translating my own writing", phrase: "translating my own writing" },
  { id: "sources", label: "Finding or summarising sources", phrase: "finding or summarising sources, which I then read myself" },
  { id: "ideas", label: "Brainstorming ideas or an outline", phrase: "brainstorming ideas and planning the structure" },
  { id: "drafting", label: "Drafting text that I then rewrote", phrase: "drafting text" },
  { id: "analysis", label: "Analysing data or writing code", phrase: "analysing data or writing code" },
] as const;
export type AiUse = (typeof AI_USES)[number]["id"];

const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join("; ")}; and ${items[items.length - 1]}`);

export function disclosureStatement(uses: AiUse[], tools: string, checkedOn?: string): string {
  const chosen = AI_USES.filter((u) => uses.includes(u.id) && u.id !== "none");
  const checked = checkedOn ? ` I reviewed the final text with PanPen's Authorship Check on ${checkedOn}.` : "";
  if (!chosen.length) {
    return uses.includes("none")
      ? `I did not use generative AI tools to write this work. The text, analysis and interpretation are my own.${checked}`
      : "";
  }
  const named = tools.replace(/\s+/g, " ").trim().slice(0, 200);
  return [
    `I used generative AI tools${named ? ` (${named})` : ""} for ${list(chosen.map((u) => u.phrase))}.`,
    chosen.some((u) => u.id === "drafting") ? "Any text first drafted with AI has been rewritten in my own words." : "",
    "The ideas, arguments and conclusions are my own. I checked every reference against its source and take full responsibility for the content of this work.",
    checked.trim(),
  ]
    .filter(Boolean)
    .join(" ");
}

export type ResolutionLog = {
  kind: "kept" | "rewritten" | "deleted";
  at: string;
  paragraph: number;
  reasons: string[];
  before: string;
  after?: string;
  note?: string;
};

export type WritingRecord = {
  start: { at: string; how: "typed" | "pasted" | "uploaded"; words: number; name?: string } | null;
  pastes: { at: string; chars: number; stillPresent: boolean }[];
};

export type ReportInput = {
  title: string;
  date: string;
  result: AuthorshipResult;
  unresolved: number;
  voice: { source: "saved" | "page" | "none"; words: number };
  record: WritingRecord;
  log: ResolutionLog[];
  citations: (CitationReport & { entries: ReferenceEntry[] }) | null;
  references: { entry: ReferenceEntry; result: RefResult }[] | null;
  disclosure: string;
  formatTime: (iso: string) => string;
};

const REF_LABEL: Record<RefResult["status"], string> = {
  verified: "DOI matches",
  found: "Found",
  mismatch: "DOI points to a different work",
  doi_not_found: "DOI does not exist",
  not_found: "Not found in Crossref (check by hand)",
  error: "Not checked",
};

const indent = (s: string) => s.split("\n").map((l) => `    ${l}`).join("\n");

export function buildReport(r: ReportInput): string {
  const t = r.formatTime;
  const counts = { kept: 0, rewritten: 0, deleted: 0 };
  for (const l of r.log) counts[l.kind]++;
  const out: string[] = [
    "PanPen — Authorship Check Report",
    "=================================",
    `Document: ${r.title || "Untitled"}`,
    `Report date: ${r.date}`,
    `Length: ${r.result.words.toLocaleString()} words, ${r.result.checked} paragraphs checked`,
    "",
    "WHAT THIS REPORT IS",
    "This is a record of the author's own review of their writing: what was flagged, why, and what the author did about it. It is not an AI-detector score. Flags are reasons to look again, not proof. The author produced this report, so a reader should treat it as the author's account, supported by the writing record below.",
    "",
    "SUMMARY",
    `Passages flagged and resolved: ${counts.rewritten} rewritten by the author, ${counts.deleted} deleted, ${counts.kept} confirmed as the author's own.`,
    `Passages still flagged: ${r.unresolved}.`,
    "",
    "WRITING RECORD",
  ];
  if (!r.record.start) out.push("No writing record: the text was not written or pasted in PanPen.");
  else if (r.record.start.how === "typed") out.push(`Writing began in PanPen on ${t(r.record.start.at)}. Typed text is not flagged.`);
  else {
    const how = r.record.start.how === "uploaded" ? `uploaded${r.record.start.name ? ` from “${r.record.start.name}”` : ""}` : r.record.start.how;
    out.push(`Starting draft: ${r.record.start.words.toLocaleString()} words, ${how} on ${t(r.record.start.at)}. PanPen can't tell where a starting draft came from.`);
  }
  if (r.record.pastes.length) {
    out.push(`Later pastes (${r.record.pastes.length}):`);
    for (const p of r.record.pastes) out.push(`  - ${t(p.at)}: ${p.chars.toLocaleString()} characters${p.stillPresent ? ", still in the text unchanged" : ", since rewritten or removed"}`);
  } else if (r.record.start) out.push("No text was pasted in after the starting draft.");
  out.push(
    "",
    "VOICE COMPARISON",
    r.voice.source === "none"
      ? "Not done: no earlier writing by the author was provided."
      : `Each paragraph was compared with ${r.voice.words.toLocaleString()} words of the author's earlier writing (${r.voice.source === "saved" ? "the writing sample saved in their PanPen settings" : "a sample provided for this check"}).`,
    "",
    "FLAGGED PASSAGES AND WHAT THE AUTHOR DID",
  );
  if (!r.log.length) out.push("None resolved yet.");
  r.log.forEach((l, i) => {
    const verb = l.kind === "kept" ? "Confirmed as the author's own" : l.kind === "rewritten" ? "Rewritten by the author" : "Deleted";
    out.push(`${i + 1}. Paragraph ${l.paragraph} — ${verb} (${t(l.at)})`, `    Why it was flagged: ${l.reasons.join("; ") || "—"}`);
    if (l.note) out.push(`    Author's note: ${l.note}`);
    out.push("    Before:", indent(l.before));
    if (l.after) out.push("    After:", indent(l.after));
  });
  const open = r.result.paragraphs.filter((p) => p.level === "check");
  if (r.unresolved && open.length) {
    out.push("", "STILL FLAGGED");
    for (const p of open) out.push(`- Paragraph ${p.number}: ${p.reasons.map((x) => x.title).join("; ")}`);
  }
  out.push("", "REFERENCES");
  if (!r.citations || !r.citations.entries.length) out.push("No reference list was found.");
  else {
    const c = r.citations;
    out.push(`${c.entries.length} entries in the reference list; citation style: ${c.style === "none" ? "no in-text citations found" : c.style}.`);
    if (c.missing.length) out.push(`Cited in the text but missing from the list: ${c.missing.map((m) => m.label).join("; ")}.`);
    if (c.uncited.length) out.push(`Listed but not cited in the text: ${c.uncited.map((e) => `#${e.number}`).join(", ")}.`);
    if (r.references) {
      out.push("Lookup results:");
      for (const { entry, result } of r.references) {
        out.push(`  ${entry.number}. ${REF_LABEL[result.status]} — ${entry.text.slice(0, 160)}${entry.text.length > 160 ? "…" : ""}`);
        if (result.status === "mismatch" && result.match) out.push(`     That DOI belongs to: “${result.match.title}”`);
      }
    } else out.push("The entries were not looked up in Crossref.");
  }
  out.push("", "AI-USE DISCLOSURE", r.disclosure || "Not completed.", "", "Powered by Tolbert Innovation Hub (tolbertinnovationhub.org)");
  return out.join("\n");
}
