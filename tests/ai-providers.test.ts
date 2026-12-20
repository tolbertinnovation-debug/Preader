import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatCompletion, ChatApiError, extractJson, type ClientOptions } from "@/lib/ai/chat-client";
import { aiCredit } from "@/lib/ai/credit";
import { GRANDPA_LIMITS, grandpaMessages, splitText } from "@/lib/ai/grandpa";
import { GrandpaProvider, LlamaProvider, mapError, parseOutput } from "@/lib/ai/provider";
import { IncompleteError } from "@/lib/ai/types";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/http";

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const status = (code: number, body = "{}", headers: Record<string, string> = {}) => new Response(body, { status: code, headers });
const apiError = (code: number, errCode: string) => status(code, JSON.stringify({ error: { message: errCode, type: "x", code: errCode } }));

function opts(fetchImpl: typeof fetch, extra: Partial<ClientOptions> = {}): ClientOptions {
  return { apiKey: "test-key", baseUrl: "https://libgrandpaai.com/v1/", timeoutMs: 5_000, maxRetries: 2, fetchImpl, ...extra };
}

const segmentsJson = JSON.stringify({ segments: [{ id: "s1", revised: "Better text.", changes: "Tightened.", meaning_risk: "none", risk_note: "" }] });
const completion = (content: string, finish_reason = "stop") => ({ choices: [{ finish_reason, message: { role: "assistant", content } }] });
const body = (c: Call) => JSON.parse(String(c.init.body));
const call = { instructions: "Edit.", input: "Segments to revise: {}", signal: new AbortController().signal };

describe("chatCompletion", () => {
  it("posts to the chat completions endpoint with a bearer key", async () => {
    const f = fakeFetch([ok(completion("{}"))]);
    await chatCompletion({ model: "m", messages: [{ role: "user", content: "hi" }] }, new AbortController().signal, opts(f.impl));
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://libgrandpaai.com/v1/chat/completions");
    expect((f.calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    expect(body(f.calls[0]!).model).toBe("m");
  });

  it("retries rate limits and 5xx, then succeeds", async () => {
    const f = fakeFetch([status(429, "{}", { "retry-after": "0" }), status(503), ok(completion("{}"))]);
    const res = await chatCompletion({ model: "m", messages: [] }, new AbortController().signal, opts(f.impl));
    expect(f.calls).toHaveLength(3);
    expect(res.choices?.[0]?.finish_reason).toBe("stop");
  });

  it("does not retry a 429 that means the key is out of credit", async () => {
    const f = fakeFetch([apiError(429, "credit_used_up")]);
    const err = await chatCompletion({ model: "m", messages: [] }, new AbortController().signal, opts(f.impl)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatApiError);
    expect((err as ChatApiError).code).toBe("credit_used_up");
    expect(f.calls).toHaveLength(1);
  });

  it("does not retry client errors and keeps the provider's message and code", async () => {
    const f = fakeFetch([apiError(400, "invalid_messages")]);
    const err = (await chatCompletion({ model: "m", messages: [] }, new AbortController().signal, opts(f.impl)).catch((e: unknown) => e)) as ChatApiError;
    expect(err.status).toBe(400);
    expect(err.code).toBe("invalid_messages");
    expect(f.calls).toHaveLength(1);
  });

  it("propagates a caller abort as an AbortError", async () => {
    const ac = new AbortController();
    ac.abort();
    const f = fakeFetch([Object.assign(new Error("aborted"), { name: "AbortError" })]);
    const err = await chatCompletion({ model: "m", messages: [] }, ac.signal, opts(f.impl)).catch((e: unknown) => e);
    expect((err as Error).name).toBe("AbortError");
  });
});

describe("extractJson", () => {
  it("accepts bare JSON, fenced JSON and JSON with surrounding text", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Here you go: {"a":3} Hope that helps.')).toEqual({ a: 3 });
  });
});

describe("parseOutput", () => {
  it("normalises missing optional fields and drops malformed entries", () => {
    const out = parseOutput(JSON.stringify({ segments: [{ id: "a", revised: "x" }, { id: 3 }, { id: "b", revised: "y", meaning_risk: "high", risk_note: "n", changes: "c" }] }));
    expect(out).toEqual([
      { id: "a", revised: "x", changes: "", meaning_risk: "none", risk_note: "" },
      { id: "b", revised: "y", changes: "c", meaning_risk: "high", risk_note: "n" },
    ]);
  });

  it("rejects unreadable output", () => {
    expect(() => parseOutput("not json")).toThrow(HttpError);
  });
});

describe("mapError", () => {
  const mapped = (e: unknown) => {
    try {
      mapError(e);
    } catch (err) {
      return err as HttpError;
    }
    throw new Error("mapError returned");
  };

  it("explains Grandpa's quota and size errors in plain language", () => {
    for (const code of ["credit_used_up", "daily_limit_reached", "key_spend_limit", "insufficient_quota"]) {
      expect(mapped(new ChatApiError(429, code, code)).code).toBe("ai_quota");
    }
    expect(mapped(new ChatApiError(429, "slow down", "rate_limited")).code).toBe("ai_busy");
    expect(mapped(new ChatApiError(400, "too long", "message_too_long")).status).toBe(413);
    expect(mapped(new ChatApiError(401, "bad key", "invalid_api_key")).code).toBe("ai_unconfigured");
    expect(mapped(new ChatApiError(403, "paused", "key_paused")).code).toBe("ai_unconfigured");
  });
});

describe("GrandpaProvider", () => {
  it("uses code mode in English with the schema in the instructions, and parses fenced JSON", async () => {
    const f = fakeFetch([ok(completion("```json\n" + segmentsJson + "\n```"))]);
    const out = await new GrandpaProvider(opts(f.impl)).rewrite(call);
    expect(out[0]).toMatchObject({ id: "s1", revised: "Better text." });
    const b = body(f.calls[0]!);
    expect(b.model).toBe("grandpa-ai");
    expect(b.grandpa).toEqual({ mode: "code", language: "english" });
    expect(b.response_format).toBeUndefined();
    expect(b.max_tokens).toBeLessThanOrEqual(GRANDPA_LIMITS.maxTokens);
    expect(b.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
    expect(b.messages[0].content).toMatch(/^Edit\.[\s\S]*Respond with ONLY a JSON object[\s\S]*"segments"/);
  });

  it("treats a truncated response as incomplete so the batch can be split", async () => {
    const f = fakeFetch([ok(completion('{"segments":[', "length"))]);
    await expect(new GrandpaProvider(opts(f.impl)).rewrite(call)).rejects.toBeInstanceOf(IncompleteError);
  });

  it("runs at most two batches at once (the key allows 20 requests a minute)", () => {
    expect(new GrandpaProvider(opts(fakeFetch([]).impl)).maxConcurrency).toBe(2);
  });

  it("returns Editor feedback as parsed JSON", async () => {
    const schema = { type: "object", properties: { score: { type: "number" } }, required: ["score"] };
    const f = fakeFetch([ok(completion('{"score": 7}'))]);
    expect(await new GrandpaProvider(opts(f.impl)).structured(call, "assessment", schema)).toEqual({ score: 7 });
    expect(body(f.calls[0]!).messages[0].content).toContain('"title":"assessment"');
  });

  it("refuses to call without a key", async () => {
    const err = (await new GrandpaProvider(opts(fakeFetch([]).impl, { apiKey: "" })).rewrite(call).catch((e: unknown) => e)) as HttpError;
    expect(err.code).toBe("ai_unconfigured");
  });

  it("returns no embeddings", async () => {
    expect(await new GrandpaProvider(opts(fakeFetch([]).impl)).embed()).toBeNull();
  });
});

describe("grandpaMessages", () => {
  it("sends short input as one user message", () => {
    expect(grandpaMessages("sys", "hello")).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ]);
  });

  it("splits input longer than one message into labelled parts within the limits", () => {
    const input = "word ".repeat(14_000); // 70,000 characters
    const msgs = grandpaMessages("sys", input);
    const users = msgs.slice(1);
    expect(users.length).toBe(3);
    for (const m of users) expect(m.content.length).toBeLessThanOrEqual(GRANDPA_LIMITS.messageChars);
    expect(users[0]!.content).toMatch(/^\[Part 1 of 3 .*do not answer yet\.\]/);
    expect(users[2]!.content).toMatch(/^\[Part 3 of 3 .*now answer/);
    expect(users.map((m) => m.content.replace(/^\[[^\]]*\]\n/, "")).join("")).toBe(input);
  });

  it("refuses instructions or input beyond Grandpa's limits", () => {
    expect(() => grandpaMessages("x".repeat(GRANDPA_LIMITS.messageChars + 1), "hi")).toThrow(HttpError);
    expect(() => grandpaMessages("sys", "word ".repeat(20_000))).toThrow(HttpError);
  });

  it("splitText breaks at whitespace", () => {
    expect(splitText("aaa bbb ccc", 8)).toEqual(["aaa bbb", " ccc"]);
  });
});

describe("LlamaProvider", () => {
  const llamaOpts = (f: typeof fetch) => opts(f, { baseUrl: "https://api.llama.com/compat/v1" });

  it("sends a JSON schema response format and parses segments", async () => {
    const f = fakeFetch([ok(completion(segmentsJson))]);
    const out = await new LlamaProvider(llamaOpts(f.impl)).rewrite(call);
    expect(out[0]).toMatchObject({ id: "s1", revised: "Better text." });
    const b = body(f.calls[0]!);
    expect(f.calls[0]!.url).toBe("https://api.llama.com/compat/v1/chat/completions");
    expect(b.response_format.type).toBe("json_schema");
    expect(b.model).toMatch(/Llama/);
    expect(b.grandpa).toBeUndefined();
  });

  it("maps auth failures to a friendly 503", async () => {
    const f = fakeFetch([status(401)]);
    const err = (await new LlamaProvider(llamaOpts(f.impl)).rewrite(call).catch((e: unknown) => e)) as HttpError;
    expect(err.status).toBe(503);
    expect(err.code).toBe("ai_unconfigured");
  });

  it("reports a truncated Editor reply as incomplete", async () => {
    const f = fakeFetch([ok(completion('{"score":', "length"))]);
    const err = (await new LlamaProvider(llamaOpts(f.impl)).structured(call, "assessment", {}).catch((e: unknown) => e)) as HttpError;
    expect(err.code).toBe("editor_incomplete");
  });
});

describe("provider selection", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses Grandpa AI when its key is set and AI_PROVIDER is not", () => {
    vi.stubEnv("AI_PROVIDER", "");
    vi.stubEnv("GRANDPA_API_KEY", "gpa_x");
    expect(env.aiProvider).toBe("grandpa");
  });

  it("falls back to the Llama API without a Grandpa key", () => {
    vi.stubEnv("AI_PROVIDER", "");
    vi.stubEnv("GRANDPA_API_KEY", "");
    expect(env.aiProvider).toBe("llama");
  });

  it("follows an explicit AI_PROVIDER", () => {
    vi.stubEnv("GRANDPA_API_KEY", "gpa_x");
    vi.stubEnv("AI_PROVIDER", "llama");
    expect(env.aiProvider).toBe("llama");
    vi.stubEnv("AI_PROVIDER", "Grandpa");
    expect(env.aiProvider).toBe("grandpa");
  });
});

describe("aiCredit", () => {
  it("names the service that made a rewrite", () => {
    expect(aiCredit("grandpa-ai")).toBe("Grandpa AI");
    expect(aiCredit("Llama-4-Maverick-17B-128E-Instruct-FP8")).toBe("Meta Llama");
    expect(aiCredit("mock-editor")).toBeNull();
    expect(aiCredit(undefined)).toBeNull();
  });
});
