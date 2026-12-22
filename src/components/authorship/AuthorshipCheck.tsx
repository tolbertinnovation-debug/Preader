"use client";

import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { BookOpenCheck, Check, ClipboardCopy, Download, FileUp, PenLine, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { Alert, Badge, Button, Card, Label, Segmented, cx, inputClass, useToast } from "@/components/ui";
import { ApiError, api, downloadBlob, slug, toApiError } from "@/lib/client";
import { AUTHORSHIP_LIMITS, checkAuthorship, paragraphKey, replaceRange, type Mark, type ParagraphCheck, type PasteEvent } from "@/lib/authorship/check";
import type { RefResult } from "@/lib/authorship/crossref";
import { REFERENCE_LIMITS, crossCheckCitations, type ReferenceEntry } from "@/lib/authorship/references";
import { AI_USES, buildReport, disclosureStatement, type AiUse, type ResolutionLog, type WritingRecord } from "@/lib/authorship/report";
import { splitSentences } from "@/lib/text/readability";
import { VOICE_LIMITS, buildVoiceProfile, type VoiceProfile } from "@/lib/text/voice";
import { countWords } from "@/lib/text/words";

type Stored = {
  title: string;
  text: string;
  start: WritingRecord["start"];
  pastes: PasteEvent[];
  resolved: Record<string, "kept" | "rewritten">;
  log: ResolutionLog[];
  sample: string;
  uses: AiUse[];
  tools: string;
  refs: Record<string, RefResult>;
};
const EMPTY: Stored = { title: "", text: "", start: null, pastes: [], resolved: {}, log: [], sample: "", uses: [], tools: "", refs: {} };

/** Reads saved progress, dropping anything malformed. */
function loadStored(key: string): Stored {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Stored> | null;
    if (!raw || typeof raw !== "object") return EMPTY;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const obj = <T,>(v: unknown, fallback: T): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : fallback);
    return {
      title: str(raw.title),
      text: str(raw.text).slice(0, AUTHORSHIP_LIMITS.maxChars),
      start: obj(raw.start, null),
      pastes: Array.isArray(raw.pastes) ? raw.pastes.filter((p) => p && typeof p.at === "string" && typeof p.text === "string") : [],
      resolved: obj(raw.resolved, {}),
      log: Array.isArray(raw.log) ? raw.log.filter((l) => l && typeof l.before === "string") : [],
      sample: str(raw.sample),
      uses: Array.isArray(raw.uses) ? raw.uses.filter((u): u is AiUse => AI_USES.some((x) => x.id === u)) : [],
      tools: str(raw.tools),
      refs: obj(raw.refs, {}),
    };
  } catch {
    return EMPTY;
  }
}

type Tab = "passages" | "references" | "report";
const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const nowIso = () => new Date().toISOString();

export function AuthorshipCheck({ userId, savedVoice }: { userId: string; savedVoice: VoiceProfile | null }) {
  const storageKey = `panpen:authorship:v1:${userId}`;
  const [s, setS] = useState<Stored>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>("passages");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  // The paper, its writing record and the review are kept in this browser only.
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => {
      if (!live) return;
      setS(loadStored(storageKey));
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [storageKey]);
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(s));
      } catch {
        toast("This browser couldn't save your progress. Download the report before you leave the page.", "high");
      }
    }, 400);
    return () => clearTimeout(t);
  }, [s, loaded, storageKey, toast]);

  const update = (patch: Partial<Stored> | ((prev: Stored) => Partial<Stored>)) => setS((prev) => ({ ...prev, ...(typeof patch === "function" ? patch(prev) : patch) }));

  const fmt = useMemo(() => {
    const f = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    return (iso: string) => f.format(new Date(iso));
  }, []);

  const pageVoice = useMemo(() => (s.sample.trim() ? buildVoiceProfile(s.sample) : null), [s.sample]);
  const voice = pageVoice ?? savedVoice;
  const voiceSource: "saved" | "page" | "none" = pageVoice ? "page" : savedVoice ? "saved" : "none";

  const text = useDeferredValue(s.text);
  const result = useMemo(() => checkAuthorship(text, { voice, pastes: s.pastes, formatTime: fmt }), [text, voice, s.pastes, fmt]);
  const flagged = result.paragraphs.filter((p) => p.level !== "clear");
  const open = flagged.filter((p) => p.level === "check" && !s.resolved[p.key]);
  const notes = flagged.filter((p) => p.level === "note" && !s.resolved[p.key]);
  const resolvedHere = result.paragraphs.filter((p) => s.resolved[p.key]);
  const citations = useMemo(() => crossCheckCitations(text), [text]);

  /* ── Writing record ── */
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = e.clipboardData.getData("text/plain");
    if (pasted.trim().length < AUTHORSHIP_LIMITS.minPasteChars) return;
    if (!s.text.trim()) update({ start: { at: nowIso(), how: "pasted", words: countWords(pasted) } });
    else update((p) => ({ pastes: [...p.pastes, { at: nowIso(), text: pasted.slice(0, AUTHORSHIP_LIMITS.maxPasteChars) }].slice(-AUTHORSHIP_LIMITS.maxPastes) }));
  }
  function onType(value: string) {
    update((p) => ({ text: value, start: p.start ?? (value.trim() ? { at: nowIso(), how: "typed", words: 0 } : null) }));
  }

  async function upload(file: File) {
    if (s.text.trim() && !window.confirm("Start a new check with this file? Your current paper and review will be cleared from this page.")) return;
    setError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await fetch("/api/files/parse", { method: "POST", body: fd, credentials: "same-origin" });
      if (!res.ok) throw await toApiError(res);
      const data = (await res.json()) as { text: string; title: string };
      const body = data.text.slice(0, AUTHORSHIP_LIMITS.maxChars);
      setS((prev) => ({ ...EMPTY, sample: prev.sample, title: data.title, text: body, start: { at: nowIso(), how: "uploaded", words: countWords(body), name: file.name } }));
      setTab("passages");
      toast(`Loaded ${file.name}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "We couldn't read that file.");
    } finally {
      setUploading(false);
    }
  }

  function clearAll() {
    if (!window.confirm("Clear this paper, its writing record and your review from this browser? Download the report first if you need it.")) return;
    setS((prev) => ({ ...EMPTY, sample: prev.sample }));
  }

  /* ── Resolving a flagged paragraph ── */
  /** Finds the paragraph in the current text (it may have moved since the check ran). */
  function locate(p: ParagraphCheck): { start: number; end: number } | null {
    if (s.text.slice(p.start, p.end) === p.text) return { start: p.start, end: p.end };
    const at = s.text.indexOf(p.text);
    return at < 0 ? null : { start: at, end: at + p.text.length };
  }
  const reasonsOf = (p: ParagraphCheck) => p.reasons.map((r) => r.title);

  function keep(p: ParagraphCheck, note: string) {
    update((prev) => ({
      resolved: { ...prev.resolved, [p.key]: "kept" },
      log: [...prev.log, { kind: "kept", at: nowIso(), paragraph: p.number, reasons: reasonsOf(p), before: p.text, note: note.trim() || undefined }],
    }));
  }
  function remove(p: ParagraphCheck) {
    const at = locate(p);
    if (!at) return toast("That paragraph has changed. Check it again.", "high");
    update((prev) => ({ text: replaceRange(prev.text, at.start, at.end, ""), log: [...prev.log, { kind: "deleted", at: nowIso(), paragraph: p.number, reasons: reasonsOf(p), before: p.text }] }));
    toast("Paragraph deleted.");
  }
  function rewrite(p: ParagraphCheck, draft: string, pastedInto: string[]) {
    const at = locate(p);
    if (!at) return toast("That paragraph has changed. Check it again.", "high");
    const after = draft.trim();
    update((prev) => ({
      text: replaceRange(prev.text, at.start, at.end, after),
      pastes: [...prev.pastes, ...pastedInto.map((t) => ({ at: nowIso(), text: t }))].slice(-AUTHORSHIP_LIMITS.maxPastes),
      // Text pasted into a rewrite isn't the writer's own words, so it stays flagged.
      resolved: pastedInto.length ? prev.resolved : { ...prev.resolved, [paragraphKey(after)]: "rewritten" },
      log: [...prev.log, { kind: "rewritten", at: nowIso(), paragraph: p.number, reasons: reasonsOf(p), before: p.text, after, note: pastedInto.length ? "The rewrite included pasted text." : undefined }],
    }));
    toast(pastedInto.length ? "Saved. The pasted part is still flagged." : "Rewrite saved.");
  }

  /* ── References ── */
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  const refKey = (e: ReferenceEntry) => paragraphKey(e.text);
  const unchecked = citations.entries.filter((e) => !s.refs[refKey(e)] || s.refs[refKey(e)]!.status === "error");
  async function lookUp() {
    if (!unchecked.length) return;
    const todo = [...unchecked];
    setChecking({ done: 0, total: todo.length });
    setError(null);
    try {
      for (let i = 0; i < todo.length; i += REFERENCE_LIMITS.batch) {
        const batch = todo.slice(i, i + REFERENCE_LIMITS.batch);
        const { results } = await api<{ results: RefResult[] }>("/api/authorship/references", {
          body: { entries: batch.map((e) => ({ text: e.text, doi: e.doi, year: e.year })) },
        });
        update((prev) => ({ refs: { ...prev.refs, ...Object.fromEntries(batch.map((e, j) => [refKey(e), results[j]!])) } }));
        setChecking({ done: Math.min(todo.length, i + batch.length), total: todo.length });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The reference check failed. Please try again.");
    } finally {
      setChecking(null);
    }
  }

  /* ── Report ── */
  const today = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date()), []);
  const statement = disclosureStatement(s.uses, s.tools, today);
  function toggleUse(id: AiUse) {
    update((prev) => {
      if (id === "none") return { uses: prev.uses.includes("none") ? [] : ["none"] };
      const rest = prev.uses.filter((u) => u !== "none");
      return { uses: rest.includes(id) ? rest.filter((u) => u !== id) : [...rest, id] };
    });
  }
  function downloadReport() {
    const now = collapse(s.text);
    const report = buildReport({
      title: s.title,
      date: today,
      result,
      unresolved: open.length,
      voice: { source: voiceSource, words: voice?.words ?? 0 },
      record: {
        start: s.start,
        pastes: s.pastes.map((p) => ({
          at: p.at,
          chars: p.text.length,
          stillPresent: splitSentences(p.text).some((x) => collapse(x).length >= 30 && now.includes(collapse(x))),
        })),
      },
      log: s.log,
      citations,
      references: citations.entries.some((e) => s.refs[refKey(e)]) ? citations.entries.map((entry) => ({ entry, result: s.refs[refKey(entry)] ?? { status: "error", detail: "", match: null } })) : null,
      disclosure: statement,
      formatTime: fmt,
    });
    downloadBlob(new Blob([report], { type: "text/plain;charset=utf-8" }), `${slug(s.title || "paper")}-authorship-report.txt`);
  }
  async function copyStatement() {
    try {
      await navigator.clipboard.writeText(statement);
      toast("Statement copied.");
    } catch {
      toast("Could not copy. Select the statement and copy it manually.", "high");
    }
  }

  const words = countWords(s.text);
  const refProblems = citations.entries.filter((e) => ["mismatch", "doi_not_found"].includes(s.refs[refKey(e)]?.status ?? "")).length;

  return (
    <main className="mx-auto max-w-[1500px] px-4 py-8 sm:px-6">
      <div className="mb-7 max-w-3xl">
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-forest">
          <ShieldCheck className="size-4" aria-hidden /> Every sentence yours, and you can show it
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Authorship Check</h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Find passages that may not be your own writing, see exactly why each was flagged, and fix them yourself. No AI writes anything here, and your paper stays in this
          browser (only reference entries are sent out, to be looked up).
        </p>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <div className="space-y-5 lg:sticky lg:top-20">
          <Card className="p-5 sm:p-6">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input
                aria-label="Paper title"
                value={s.title}
                onChange={(e) => update({ title: e.target.value.slice(0, 200) })}
                placeholder="Paper title"
                className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-ink placeholder:text-muted/70 focus:outline-none"
              />
              <input ref={fileRef} type="file" accept=".txt,.md,.docx,.pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
              <Button variant="secondary" size="sm" loading={uploading} onClick={() => fileRef.current?.click()}>
                <FileUp className="size-4" aria-hidden /> Upload
              </Button>
              {s.text && (
                <Button variant="ghost" size="sm" onClick={clearAll} title="Start a new check">
                  <RotateCcw className="size-4" aria-hidden /> New
                </Button>
              )}
            </div>
            <Label htmlFor="authorship-text" hint={`${words.toLocaleString()} words`}>Your paper</Label>
            <textarea
              id="authorship-text"
              value={s.text}
              maxLength={AUTHORSHIP_LIMITS.maxChars}
              onChange={(e) => onType(e.target.value)}
              onPaste={onPaste}
              placeholder="Upload your paper (Word, PDF or text) or paste it here. Keep writing here and PanPen records what you type and what you paste."
              className={`${inputClass} min-h-[22rem] resize-y font-serif text-[15px] leading-7`}
            />
            <WritingRecordLine start={s.start} pastes={s.pastes.length} fmt={fmt} />
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="font-semibold text-ink">Your earlier writing</h2>
            <p className="mt-1 text-sm text-muted">
              Each paragraph is compared with how you write.{" "}
              {voiceSource === "saved"
                ? `Using the ${savedVoice!.words.toLocaleString()}-word sample saved in your Settings.`
                : voiceSource === "page"
                  ? `Using the ${pageVoice!.words.toLocaleString()}-word sample below.`
                  : "Add a sample to turn this on."}
            </p>
            <details className="mt-3" open={voiceSource === "none"}>
              <summary className="cursor-pointer text-sm font-medium text-forest">{voiceSource === "page" ? "Edit the sample" : "Paste writing you did yourself"}</summary>
              <textarea
                aria-label="Earlier writing sample"
                value={s.sample}
                maxLength={15000}
                onChange={(e) => update({ sample: e.target.value })}
                placeholder="Paste a few paragraphs you wrote without AI, ideally from before 2022: an old essay, report or thesis chapter."
                className={`${inputClass} mt-2 min-h-32 text-sm`}
              />
              {s.sample.trim() && !pageVoice && <p className="mt-1 text-xs text-risk-medium">Add at least {VOICE_LIMITS.minWords} words.</p>}
              <p className="mt-1 text-xs text-muted">
                This sample stays in this browser. To keep one on your account, use <Link href="/app/settings" className="text-forest underline">Settings</Link>.
              </p>
            </details>
          </Card>
        </div>

        <div className="min-w-0 space-y-5" aria-live="polite">
          {error && <Alert onClose={() => setError(null)}>{error}</Alert>}
          <Segmented
            label="Sections"
            value={tab}
            onChange={setTab}
            options={[
              { value: "passages", label: `Passages${open.length ? ` (${open.length})` : ""}` },
              { value: "references", label: `References${citations.entries.length ? ` (${citations.entries.length})` : ""}` },
              { value: "report", label: "Report" },
            ]}
          />

          {tab === "passages" && (
            <>
              {!result.checked ? (
                <Card className="p-6 sm:p-8">
                  <h2 className="text-xl font-semibold text-ink">How the check works</h2>
                  <ol className="mt-5 space-y-4 text-sm text-muted">
                    <li><strong className="block text-ink">1. Find</strong>Each paragraph is checked for pasted text, leftover chatbot wording, hidden characters, stock phrases, and writing that doesn&apos;t sound like your earlier work.</li>
                    <li><strong className="block text-ink">2. Decide</strong>For each flag you see the reasons. Confirm it&apos;s yours, rewrite it yourself with guiding questions, or delete it.</li>
                    <li><strong className="block text-ink">3. Show</strong>Check your references, write your AI-use statement and download a report of everything you did.</li>
                  </ol>
                  <p className="mt-6 text-xs text-muted">Flags are reasons to look again, not proof. Formal and West African academic English often uses the same phrases as AI, so PanPen never gives a score.</p>
                </Card>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2 text-sm">
                    <Badge tone={open.length ? "high" : "good"}>{open.length ? `${open.length} to review` : "Nothing left to review"}</Badge>
                    {notes.length > 0 && <Badge tone="medium">{notes.length} minor notes</Badge>}
                    {resolvedHere.length > 0 && <Badge tone="good">{resolvedHere.length} resolved</Badge>}
                    <Badge>{result.checked} paragraphs checked</Badge>
                  </div>
                  {open.map((p) => <PassageCard key={p.key} p={p} onKeep={keep} onDelete={remove} onRewrite={rewrite} />)}
                  {!open.length && (
                    <Card className="p-5 text-sm text-ink-soft">
                      <p className="flex items-center gap-2 font-semibold text-forest"><Check className="size-4" aria-hidden /> No passages need review.</p>
                      <p className="mt-1">Next, check your <button type="button" className="text-forest underline" onClick={() => setTab("references")}>references</button> and download your <button type="button" className="text-forest underline" onClick={() => setTab("report")}>report</button>.</p>
                    </Card>
                  )}
                  {notes.length > 0 && (
                    <details className="rounded-2xl border border-line bg-surface p-4">
                      <summary className="cursor-pointer text-sm font-semibold text-ink">Minor notes ({notes.length}): one weak sign each</summary>
                      <div className="mt-4 space-y-4">{notes.map((p) => <PassageCard key={p.key} p={p} onKeep={keep} onDelete={remove} onRewrite={rewrite} />)}</div>
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {tab === "references" && (
            <Card className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-ink"><BookOpenCheck className="size-5" aria-hidden /> References</h2>
              {!citations.entries.length ? (
                <p className="mt-3 text-sm text-muted">No reference list found. Put your references under a heading such as “References” or “Bibliography”.</p>
              ) : (
                <>
                  <p className="mt-2 text-sm text-muted">
                    {citations.entries.length} entries.{" "}
                    {citations.style === "none" ? "No in-text citations were found." : `In-text citations: ${citations.style === "numeric" ? "numbered" : "author and year"}.`}
                  </p>
                  {(citations.missing.length > 0 || citations.uncited.length > 0) && (
                    <div className="mt-4 space-y-2 text-sm">
                      {citations.missing.length > 0 && (
                        <Alert tone="medium">Cited in the text but not in your list: {citations.missing.map((m) => m.label).join("; ")}.</Alert>
                      )}
                      {citations.uncited.length > 0 && (
                        <Alert tone="medium">In your list but never cited: {citations.uncited.map((e) => `#${e.number}${e.author ? ` (${e.author}${e.year ? `, ${e.year}` : ""})` : ""}`).join(", ")}.</Alert>
                      )}
                    </div>
                  )}
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <Button onClick={lookUp} loading={!!checking} disabled={!unchecked.length}>
                      {checking ? `Looking up ${checking.done + 1}–${Math.min(checking.total, checking.done + REFERENCE_LIMITS.batch)} of ${checking.total}…` : unchecked.length ? `Look up ${unchecked.length} reference${unchecked.length === 1 ? "" : "s"}` : "All references looked up"}
                    </Button>
                    {refProblems > 0 && <Badge tone="high">{refProblems} with a problem</Badge>}
                  </div>
                  <p className="mt-2 text-xs text-muted">Each entry is looked up in Crossref, which lists most journal articles. This takes a few seconds per reference. Only the reference text is sent.</p>
                  <ol className="mt-5 space-y-3">
                    {citations.entries.map((e) => <ReferenceRow key={e.number} entry={e} result={s.refs[refKey(e)]} />)}
                  </ol>
                </>
              )}
            </Card>
          )}

          {tab === "report" && (
            <>
              <Card className="p-5 sm:p-6">
                <h2 className="text-lg font-semibold text-ink">Your AI-use statement</h2>
                <p className="mt-1 text-sm text-muted">Tick everything you used AI for in this paper. Many journals and universities ask for this.</p>
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {AI_USES.map((u) => (
                    <label key={u.id} className={cx("flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm", s.uses.includes(u.id) ? "border-forest bg-forest-soft text-ink" : "border-line text-ink-soft")}>
                      <input type="checkbox" className="mt-0.5 accent-[var(--color-forest)]" checked={s.uses.includes(u.id)} onChange={() => toggleUse(u.id)} />
                      {u.label}
                    </label>
                  ))}
                </div>
                {s.uses.some((u) => u !== "none") && (
                  <div className="mt-4">
                    <Label htmlFor="authorship-tools">Which tools?</Label>
                    <input id="authorship-tools" value={s.tools} maxLength={200} onChange={(e) => update({ tools: e.target.value })} placeholder="For example: ChatGPT, Grammarly, PanPen" className={inputClass} />
                  </div>
                )}
                {statement && (
                  <div className="mt-4 rounded-xl bg-sunken p-4">
                    <p className="text-sm leading-relaxed text-ink">{statement}</p>
                    <Button variant="secondary" size="sm" className="mt-3" onClick={copyStatement}><ClipboardCopy className="size-4" aria-hidden /> Copy statement</Button>
                  </div>
                )}
              </Card>
              <Card className="p-5 sm:p-6">
                <h2 className="text-lg font-semibold text-ink">Authorship report</h2>
                <ul className="mt-3 space-y-1 text-sm text-ink-soft">
                  <li>{s.log.length} flagged passages resolved ({s.log.filter((l) => l.kind === "rewritten").length} rewritten, {s.log.filter((l) => l.kind === "deleted").length} deleted, {s.log.filter((l) => l.kind === "kept").length} confirmed as yours)</li>
                  <li className={open.length ? "text-risk-high" : undefined}>{open.length} passages still to review</li>
                  <li>Writing record: {s.start ? `${s.pastes.length} later paste${s.pastes.length === 1 ? "" : "s"}` : "none"}</li>
                  <li>References: {citations.entries.length ? `${citations.entries.length} entries${citations.entries.some((e) => s.refs[refKey(e)]) ? ", looked up" : ", not looked up yet"}` : "no list found"}</li>
                  <li className={statement ? undefined : "text-risk-medium"}>AI-use statement: {statement ? "done" : "not done"}</li>
                </ul>
                <Button className="mt-5" onClick={downloadReport} disabled={!result.checked}><Download className="size-4" aria-hidden /> Download report</Button>
                <p className="mt-3 text-xs leading-relaxed text-muted">
                  The report records what was flagged, why, and what you did, with before-and-after text. It is your own account, not a detector score, so share it alongside your paper with your supervisor or journal.
                </p>
              </Card>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

function WritingRecordLine({ start, pastes, fmt }: { start: WritingRecord["start"]; pastes: number; fmt: (iso: string) => string }) {
  if (!start) return <p className="mt-2 text-xs text-muted">Writing record: starts when you add your paper.</p>;
  const how = start.how === "uploaded" ? `Uploaded ${start.name ?? "a file"}` : start.how === "pasted" ? "Pasted a starting draft" : "Started typing";
  return (
    <p className="mt-2 text-xs text-muted">
      Writing record: {how} on {fmt(start.at)}. {pastes ? `${pastes} later paste${pastes === 1 ? "" : "s"} recorded.` : "No later pastes."}
    </p>
  );
}

const MARK_CLASS: Record<Mark["kind"], string> = {
  pasted: "bg-gold-soft",
  artifact: "bg-risk-high-bg text-risk-high",
  hidden: "bg-risk-high-bg text-risk-high ring-1 ring-risk-high",
  phrase: "underline decoration-risk-medium decoration-2 underline-offset-4",
};

function Highlighted({ text, marks }: { text: string; marks: Mark[] }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of marks) {
    if (m.start < at) continue;
    if (m.start > at) out.push(text.slice(at, m.start));
    const inner = text.slice(m.start, m.end);
    out.push(
      <mark key={m.start} title={m.note} className={cx("rounded-sm bg-transparent text-inherit", MARK_CLASS[m.kind])}>
        {m.kind === "hidden" && !inner.trim() ? "⍰" : inner}
      </mark>,
    );
    at = m.end;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

function PassageCard({
  p,
  onKeep,
  onDelete,
  onRewrite,
}: {
  p: ParagraphCheck;
  onKeep: (p: ParagraphCheck, note: string) => void;
  onDelete: (p: ParagraphCheck) => void;
  onRewrite: (p: ParagraphCheck, draft: string, pasted: string[]) => void;
}) {
  const [mode, setMode] = useState<"idle" | "keep" | "rewrite" | "delete">("idle");
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState("");
  const [pasted, setPasted] = useState<string[]>([]);

  function onPasteDraft(e: ClipboardEvent<HTMLTextAreaElement>) {
    const t = e.clipboardData.getData("text/plain");
    if (t.trim().length >= 20) setPasted((xs) => [...xs, t.slice(0, AUTHORSHIP_LIMITS.maxPasteChars)]);
  }

  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-ink">Paragraph {p.number}</h3>
        <Badge tone={p.level === "check" ? "high" : "medium"}>{p.level === "check" ? "Review" : "Minor note"}</Badge>
      </div>
      <p className="mt-3 whitespace-pre-wrap break-words font-serif text-[15px] leading-7 text-ink">
        <Highlighted text={p.text} marks={p.marks} />
      </p>
      <ul className="mt-4 space-y-2">
        {p.reasons.map((r) => (
          <li key={r.kind} className="text-sm">
            <span className="font-semibold text-ink">{r.title}</span>
            <span className="ml-2 text-xs uppercase tracking-wide text-muted">{r.strength} sign</span>
            <p className="mt-0.5 leading-relaxed text-ink-soft">{r.detail}</p>
          </li>
        ))}
      </ul>

      {mode === "idle" && (
        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setMode("rewrite")}><PenLine className="size-4" aria-hidden /> Rewrite it myself</Button>
          <Button size="sm" variant="secondary" onClick={() => setMode("keep")}><Check className="size-4" aria-hidden /> This is mine</Button>
          <Button size="sm" variant="ghost" onClick={() => setMode("delete")}><Trash2 className="size-4" aria-hidden /> Delete</Button>
        </div>
      )}

      {mode === "keep" && (
        <div className="mt-5 space-y-2">
          <Label htmlFor={`keep-${p.key}`} hint="Optional">Where did this text come from?</Label>
          <input id={`keep-${p.key}`} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="For example: from my 2023 field notes" className={inputClass} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => onKeep(p, note)}>Confirm it&apos;s mine</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("idle")}>Cancel</Button>
          </div>
        </div>
      )}

      {mode === "delete" && (
        <div className="mt-5 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-soft">Delete this paragraph from your paper?</span>
          <Button size="sm" variant="danger" onClick={() => onDelete(p)}>Delete paragraph</Button>
          <Button size="sm" variant="ghost" onClick={() => setMode("idle")}>Cancel</Button>
        </div>
      )}

      {mode === "rewrite" && (
        <div className="mt-5 rounded-xl border border-gold/40 bg-gold-soft p-4">
          <h4 className="text-sm font-semibold text-ink">Answer these, then write it your way</h4>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink-soft">{p.questions.map((q) => <li key={q}>{q}</li>)}</ol>
          <textarea
            aria-label={`Your rewrite of paragraph ${p.number}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={onPasteDraft}
            placeholder="Write the paragraph in your own words…"
            className={`${inputClass} mt-3 min-h-40 font-serif leading-7`}
          />
          {pasted.length > 0 && <p className="mt-2 text-xs text-risk-medium">You pasted text into your rewrite. It will be recorded, and the pasted part will stay flagged.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={!draft.trim()} onClick={() => onRewrite(p, draft, pasted)}>Replace the paragraph</Button>
            {!draft && <Button size="sm" variant="secondary" onClick={() => setDraft(p.text)}>Start from the original</Button>}
            <Button size="sm" variant="ghost" onClick={() => { setMode("idle"); setDraft(""); setPasted([]); }}>Cancel</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

const REF_BADGE: Record<RefResult["status"], { tone: "good" | "high" | "medium" | "neutral"; label: string }> = {
  verified: { tone: "good", label: "DOI matches" },
  found: { tone: "good", label: "Found" },
  mismatch: { tone: "high", label: "Wrong DOI" },
  doi_not_found: { tone: "high", label: "DOI doesn't exist" },
  not_found: { tone: "medium", label: "Check by hand" },
  error: { tone: "neutral", label: "Not checked" },
};

function ReferenceRow({ entry, result }: { entry: ReferenceEntry; result: RefResult | undefined }) {
  const badge = result ? REF_BADGE[result.status] : null;
  const doi = result?.match?.doi ?? null;
  return (
    <li className="rounded-xl border border-line p-3 text-sm">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 w-6 shrink-0 text-right text-xs font-semibold text-muted">{entry.number}.</span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-ink-soft">{entry.text}</p>
          {result && (
            <div className="mt-2">
              <Badge tone={badge!.tone}>{badge!.label}</Badge>
              <p className="mt-1 text-xs leading-relaxed text-muted">{result.detail}</p>
              {result.match?.title && result.status === "found" && <p className="mt-1 text-xs text-muted">Record: “{result.match.title}”{result.match.year ? ` (${result.match.year})` : ""}</p>}
              {doi && (result.status === "found" || result.status === "verified" || result.status === "mismatch") && (
                <a href={`https://doi.org/${doi}`} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block break-all text-xs text-forest underline">
                  doi.org/{doi}
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
