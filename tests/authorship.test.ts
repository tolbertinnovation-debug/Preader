import { describe, expect, it, vi } from "vitest";
import { checkAuthorship, checkParagraph, paragraphKey, replaceRange, splitBlocks } from "@/lib/authorship/check";
import { checkReference, checkReferences } from "@/lib/authorship/crossref";
import { crossCheckCitations, findCitations, guessTitle, parseReferences, sameWork, titleOverlap } from "@/lib/authorship/references";
import { buildReport, disclosureStatement } from "@/lib/authorship/report";
import { buildVoiceProfile } from "@/lib/text/voice";

const OWN = `I grew up in Gbarnga, and most of what I know about farming I learned from my grandmother. She planted cassava and rice behind the house. We sold what we could at the market on Saturdays. The money was small-small, but it kept us in school. I organised my first study around her farm. I counted the bags of rice she harvested each season. I wrote it all down in a notebook. Some years were good. Others were not. In 2019 the rains came late and the harvest fell by half. I realised then that the problem was not effort. It was water, roads and prices. My neighbours said the same thing. I listened to them and wrote down what they said, word for word. That is where this research began, with a notebook and a question. The question is still mine.`;

describe("splitBlocks / replaceRange", () => {
  it("keeps offsets and marks references as preserved", () => {
    const text = "Introduction\n\nFirst paragraph here, long enough.\n\nReferences\n\nMensah, K. (2019). Title. Journal.";
    const blocks = splitBlocks(text);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "text", "preserved", "preserved"]);
    for (const b of blocks) expect(text.slice(b.start, b.end)).toBe(b.text);
  });
  it("replaces and deletes a paragraph cleanly", () => {
    const text = "One.\n\nTwo.\n\nThree.";
    const [, two] = splitBlocks(text);
    expect(replaceRange(text, two!.start, two!.end, "  New two. ")).toBe("One.\n\nNew two.\n\nThree.");
    expect(replaceRange(text, two!.start, two!.end, "")).toBe("One.\n\nThree.");
  });
  it("keys ignore whitespace differences", () => {
    expect(paragraphKey("a  b\nc")).toBe(paragraphKey("a b c"));
    expect(paragraphKey("a b c")).not.toBe(paragraphKey("a b d"));
  });
});

describe("checkParagraph", () => {
  it("passes ordinary writing", () => {
    const r = checkParagraph("We surveyed 120 farmers in Bong County between March and June. Most grew rice and cassava, and two in three sold at a weekly market.");
    expect(r.level).toBe("clear");
    expect(r.questions).toEqual([]);
  });
  it("flags chatbot leftovers strongly, with highlights and questions", () => {
    const text = "Certainly! Here is a paragraph about rice farming in Liberia. Farmers face many challenges.";
    const r = checkParagraph(text);
    expect(r.level).toBe("check");
    expect(r.reasons[0]).toMatchObject({ kind: "artifact", strength: "strong" });
    expect(text.slice(r.marks[0]!.start, r.marks[0]!.end)).toBe("Certainly! Here is");
    expect(r.questions.length).toBeGreaterThan(0);
  });
  it("only notes stock phrases (weak) and asks about the phrase", () => {
    const r = checkParagraph("Education plays a crucial role in development. Moreover, it is important to note that schools delve into many topics.");
    expect(r.level).toBe("note");
    expect(r.reasons).toHaveLength(1);
    expect(r.questions.some((q) => q.includes("plays a crucial role"))).toBe(true);
  });
  it("flags hidden characters", () => {
    const r = checkParagraph("The results were cle\u200Bar and consistent across all three districts.");
    expect(r.reasons.map((x) => x.kind)).toContain("hidden");
    expect(r.level).toBe("check");
  });
  it("flags text pasted later, and stops once the writer changes it", () => {
    const pasted = "Agricultural productivity in Liberia remains constrained by multiple interrelated factors. Infrastructure deficits limit market access for smallholder farmers.";
    const pastes = [{ at: "2026-12-22T10:15:00.000Z", text: pasted }];
    const r = checkParagraph(`Intro sentence of mine. ${pasted}`, { pastes });
    expect(r.reasons[0]).toMatchObject({ kind: "pasted", strength: "moderate" });
    expect(r.reasons[0]!.detail).toContain("2026-12-22 10:15");
    expect(r.marks.filter((m) => m.kind === "pasted")).toHaveLength(2);
    const rewritten = checkParagraph("Farming in Liberia is held back by bad roads and late rains. Farmers can't reach markets.", { pastes });
    expect(rewritten.reasons.find((x) => x.kind === "pasted")).toBeUndefined();
  });
  it("compares with the writer's own voice", () => {
    const voice = buildVoiceProfile(OWN)!;
    expect(voice.spelling).toBe("british");
    const unlike =
      "The analysis of agricultural productivity across the various counties of Liberia demonstrates that infrastructure, market access and climate variability jointly determine the yields that smallholder farmers are able to realize over successive seasons — a finding with considerable policy implications. Furthermore, the data indicate that farmers who utilize improved seed varieties and organized cooperative structures achieve substantially higher returns than those who do not — even when controlling for rainfall and soil quality across the study period. These results suggest that targeted investment in rural feeder roads and irrigation would yield the greatest improvement in household incomes and national food security over the coming decade.";
    const r = checkParagraph(unlike, { voice: { ...voice, words: 400, punctuation: { ...voice.punctuation, dashes: 0 } } });
    const v = r.reasons.find((x) => x.kind === "voice")!;
    expect(v.strength).toBe("moderate");
    expect(v.detail).toMatch(/average \d+ words/);
    expect(v.detail).toMatch(/American spelling/);
    expect(v.detail).toMatch(/long dashes/);
    expect(r.level).toBe("check");
    expect(checkParagraph(OWN, { voice }).reasons.find((x) => x.kind === "voice")).toBeUndefined();
  });
});

describe("checkAuthorship", () => {
  it("checks prose paragraphs only and numbers them as the writer sees them", () => {
    const text = "My Study\n\nAs an AI language model, I cannot browse the internet. Rice matters.\n\nReferences\n\nAs an AI model, ignored here.";
    const r = checkAuthorship(text);
    expect(r.checked).toBe(1);
    expect(r.paragraphs[0]).toMatchObject({ number: 2, level: "check" });
  });
});

const PAPER = `Rice yields fell in 2019 (Mensah, 2019; Kollie et al., 2018). Kollie et al. (2018) blamed late rains, but see also (Table 2, 2020) and (UNESCO, 2020a).
Doe and Roe (2021) disagree.

References

Kollie, J., Smith, A., & Tarr, B. (2018). Rainfall and rice in Bong County. Journal of
African Agriculture, 12(3), 45–60. https://doi.org/10.1234/jaa.2018.045.
Mensah, K. (2019). Smallholder markets in West Africa. Accra University Press.
Unused, P. (2015). A source nobody cites. Some Journal, 1, 1–2.

Appendix A
Not a reference.`;

describe("references", () => {
  it("splits the list, joining wrapped lines, and stops at an appendix", () => {
    const { entries } = parseReferences(PAPER);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ author: "Kollie", year: "2018", doi: "10.1234/jaa.2018.045" });
    expect(entries[0]!.text).toContain("Journal of African Agriculture");
    expect(entries[1]).toMatchObject({ author: "Mensah", doi: null });
  });
  it("finds author–year citations, skipping tables and figures", () => {
    const { style, citations } = findCitations(PAPER.split("References")[0]!);
    expect(style).toBe("author-year");
    const keys = citations.map((c) => `${c.author} ${c.year}`);
    expect(keys).toEqual(expect.arrayContaining(["Mensah 2019", "Kollie 2018", "UNESCO 2020", "Doe 2021"]));
    expect(keys.some((k) => k.startsWith("Table"))).toBe(false);
    expect(citations.find((c) => c.author === "Kollie")!.count).toBe(2);
  });
  it("cross-checks citations against the list", () => {
    const r = crossCheckCitations(PAPER);
    expect(r.missing.map((m) => m.author).sort()).toEqual(["Doe", "UNESCO"]);
    expect(r.uncited.map((e) => e.author)).toEqual(["Unused"]);
  });
  it("handles numeric citations", () => {
    const r = crossCheckCitations("As shown [1], and later [2–3], also [5].\n\nReferences\n\n[1] Alpha, A. (2020). One title here.\n[2] Beta, B. (2021). Two title here.\n[3] Gamma, G. (2022). Three title here.\n[4] Delta, D. (2023). Four title here.");
    expect(r.style).toBe("numeric");
    expect(r.missing.map((m) => m.number)).toEqual([5]);
    expect(r.uncited.map((e) => e.number)).toEqual([4]);
  });
  it("finds a reference's own title", () => {
    expect(guessTitle("Mensah, K. (2019). Smallholder markets in West Africa. Accra University Press.")).toBe("Smallholder markets in West Africa");
    expect(guessTitle('Doe, J. 2020. "Roads and rice: a study." Liberia Review 3.')).toBe("Roads and rice: a study.");
    expect(guessTitle("Some unstructured text without a year")).toBeNull();
  });
  it("doesn't match a short record title that is only part of the reference", () => {
    const ref = "Mensah, K. (2019). Smallholder markets in West Africa. Accra University Press.";
    expect(sameWork("West Africa", ref, 0.75)).toBe(false);
    expect(sameWork("Smallholder Markets in West Africa", ref, 0.75)).toBe(true);
  });
  it("compares titles by their content words", () => {
    expect(titleOverlap("Rainfall and Rice in Bong County", PAPER)).toBe(1);
    expect(titleOverlap("Deep learning for protein folding", PAPER)).toBe(0);
  });
});

function fakeFetch(routes: Record<string, { status: number; body?: unknown }>) {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    const hit = Object.entries(routes).find(([k]) => u.includes(k));
    const r = hit?.[1] ?? { status: 500 };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
}

const KOLLIE = { text: "Kollie, J. (2018). Rainfall and rice in Bong County. Journal of African Agriculture. https://doi.org/10.1234/jaa.2018.045", doi: "10.1234/jaa.2018.045", year: "2018" };

describe("Crossref lookups", () => {
  it("verifies a DOI whose title matches", async () => {
    const fetchImpl = fakeFetch({ "works/10.1234": { status: 200, body: { message: { DOI: "10.1234/jaa.2018.045", title: ["Rainfall and rice in Bong County"], issued: { "date-parts": [[2018]] } } } } });
    expect((await checkReference(KOLLIE, { fetchImpl })).status).toBe("verified");
  });
  it("reports a DOI that belongs to a different work", async () => {
    const fetchImpl = fakeFetch({ "works/10.1234": { status: 200, body: { message: { title: ["Deep learning for protein folding"], issued: { "date-parts": [[2021]] } } } } });
    const r = await checkReference(KOLLIE, { fetchImpl });
    expect(r.status).toBe("mismatch");
    expect(r.detail).toContain("Deep learning for protein folding");
  });
  it("uses doi.org when Crossref doesn't have the DOI", async () => {
    const missing = await checkReference(KOLLIE, { fetchImpl: fakeFetch({ "works/10.1234": { status: 404 }, "doi.org/api/handles": { status: 404, body: { responseCode: 100 } } }) });
    expect(missing.status).toBe("doi_not_found");
    const elsewhere = await checkReference(KOLLIE, { fetchImpl: fakeFetch({ "works/10.1234": { status: 404 }, "doi.org/api/handles": { status: 200, body: { responseCode: 1 } } }) });
    expect(elsewhere.status).toBe("found");
  });
  it("searches entries without a DOI and never calls a miss fake", async () => {
    const entry = { text: "Mensah, K. (2019). Smallholder markets in West Africa. Accra University Press.", doi: null, year: "2019" };
    const found = await checkReference(entry, { fetchImpl: fakeFetch({ "query.bibliographic": { status: 200, body: { message: { items: [{ DOI: "10.9/x", title: ["Smallholder Markets in West Africa"], issued: { "date-parts": [[2019]] } }] } } } }) });
    expect(found).toMatchObject({ status: "found", match: { doi: "10.9/x" } });
    const wrongYear = await checkReference(entry, { fetchImpl: fakeFetch({ "query.bibliographic": { status: 200, body: { message: { items: [{ title: ["Smallholder markets in West Africa"], issued: { "date-parts": [[2005]] } }] } } } }) });
    expect(wrongYear.status).toBe("not_found");
    expect(wrongYear.detail).toMatch(/from 2005, not 2019/);
    expect(wrongYear.detail).not.toMatch(/fake|invented/i);
  });
  it("waits and retries when Crossref says to slow down", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
      return new Response(JSON.stringify({ message: { title: ["Rainfall and rice in Bong County"] } }), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await checkReference(KOLLIE, { fetchImpl })).status).toBe("verified");
    expect(calls).toBe(2);
  });
  it("mentions a same-title record from another year", async () => {
    const entry = { text: "Vaswani, A. (2017). Attention is all you need. NeurIPS.", doi: null, year: "2017" };
    const r = await checkReference(entry, { fetchImpl: fakeFetch({ "query.bibliographic": { status: 200, body: { message: { items: [{ title: ["Attention Is All You Need"], issued: { "date-parts": [[2025]] } }] } } } }) });
    expect(r.status).toBe("not_found");
    expect(r.detail).toContain("from 2025, not 2017");
  });
  it("reports network failures as not checked, and keeps order under concurrency", async () => {
    const results = await checkReferences([KOLLIE, { ...KOLLIE, doi: null }], { fetchImpl: fakeFetch({}), concurrency: 2 });
    expect(results.map((r) => r.status)).toEqual(["error", "error"]);
  });
});

describe("disclosure and report", () => {
  it("writes a statement from the chosen uses", () => {
    expect(disclosureStatement(["none"], "")).toMatch(/^I did not use generative AI tools/);
    const s = disclosureStatement(["grammar", "drafting"], "Grandpa AI", "22 December 2026");
    expect(s).toContain("(Grandpa AI) for checking grammar, spelling and punctuation; and drafting text");
    expect(s).toContain("rewritten in my own words");
    expect(s).toContain("on 22 December 2026");
    expect(disclosureStatement([], "")).toBe("");
  });
  it("builds a report with the record, resolutions and references", () => {
    const result = checkAuthorship("As an AI language model, I think rice matters a lot here.");
    const report = buildReport({
      title: "Rice study",
      date: "22 December 2026",
      result,
      unresolved: 1,
      voice: { source: "saved", words: 420 },
      record: { start: { at: "2026-12-22T09:00:00Z", how: "uploaded", words: 3000, name: "draft.docx" }, pastes: [{ at: "2026-12-22T10:00:00Z", chars: 500, stillPresent: false }] },
      log: [{ kind: "rewritten", at: "2026-12-22T10:05:00Z", paragraph: 3, reasons: ["Pasted in"], before: "Old text.", after: "New text." }],
      citations: crossCheckCitations(PAPER),
      references: null,
      disclosure: "I did not use generative AI tools.",
      formatTime: (iso) => iso.slice(0, 16),
    });
    expect(report).toContain("It is not an AI-detector score");
    expect(report).toContain("1 rewritten by the author");
    expect(report).toContain("uploaded from “draft.docx”");
    expect(report).toContain("since rewritten or removed");
    expect(report).toContain("Paragraph 1: Leftover chatbot wording");
    expect(report).toContain("Cited in the text but missing from the list");
    expect(report).toContain("I did not use generative AI tools.");
  });
});
