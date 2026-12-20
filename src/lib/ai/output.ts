import "server-only";
import { HttpError } from "../http";
import { ChatApiError, ChatTimeoutError, extractJson, QUOTA_CODES, type ChatResponse } from "./chat-client";
import { IncompleteError, type ModelSegmentOutput } from "./types";

/** Turns a provider failure into a safe, user-facing HttpError. */
export function mapError(err: unknown): never {
  if (err instanceof HttpError || err instanceof IncompleteError) throw err;
  if (err instanceof Error && err.name === "AbortError") throw err;
  if (err instanceof ChatTimeoutError) {
    throw new HttpError(504, "ai_timeout", "The writing service took too long to respond. Try a shorter passage or try again.");
  }
  if (err instanceof ChatApiError) {
    console.error(`[preader] AI provider error ${err.status}${err.code ? ` ${err.code}` : ""}`);
    if (err.code && QUOTA_CODES.has(err.code)) {
      throw new HttpError(503, "ai_quota", "The writing service has reached its usage limit for now. Please try again later or contact the administrator.");
    }
    if (err.status === 429) throw new HttpError(503, "ai_busy", "The writing service is busy right now. Please try again in a minute.");
    if (err.code === "message_too_long" || ((err.status === 400 || err.status === 413) && /context|too long|maximum|token/i.test(err.message))) {
      throw new HttpError(413, "ai_too_long", "That passage is too long to process at once. Try splitting it.");
    }
    if (err.status === 401 || err.status === 403) {
      throw new HttpError(503, "ai_unconfigured", "The writing service is not available right now. Please contact the administrator.");
    }
    if (err.status === 400 && /safety|moderation|policy|violat/i.test(err.message)) {
      throw new HttpError(422, "ai_refused", "The writing service declined to edit this passage.");
    }
    throw new HttpError(502, "ai_error", "The writing service returned an error. Please try again.");
  }
  throw new HttpError(502, "ai_error", "Could not reach the writing service. Please try again.");
}

export function parseOutput(text: string): ModelSegmentOutput[] {
  let data: unknown;
  try {
    data = extractJson(text);
  } catch {
    throw new HttpError(502, "ai_bad_output", "The writing service returned an unreadable response. Please try again.");
  }
  const segs = (data as { segments?: unknown } | null)?.segments;
  if (!Array.isArray(segs)) throw new HttpError(502, "ai_bad_output", "The writing service returned an unexpected response.");
  return segs
    .filter(
      (s): s is ModelSegmentOutput =>
        typeof s === "object" && s !== null && typeof (s as ModelSegmentOutput).id === "string" && typeof (s as ModelSegmentOutput).revised === "string",
    )
    .map((s) => ({
      id: s.id,
      revised: s.revised,
      changes: typeof s.changes === "string" ? s.changes : "",
      meaning_risk: s.meaning_risk === "low" || s.meaning_risk === "high" ? s.meaning_risk : "none",
      risk_note: typeof s.risk_note === "string" ? s.risk_note : "",
    }));
}

/** Reads the first choice of a rewrite response: truncation, refusal, then the segments. */
export function readRewrite(res: ChatResponse): ModelSegmentOutput[] {
  const choice = res.choices?.[0];
  if (choice?.finish_reason === "length") throw new IncompleteError("max_tokens");
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
    throw new HttpError(422, "ai_refused", "The writing service declined to edit this passage.");
  }
  return parseOutput(choice?.message?.content ?? "");
}

/** Reads the first choice of an Editor feedback response as JSON. */
export function readStructured(res: ChatResponse): unknown {
  const choice = res.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new HttpError(502, "editor_incomplete", "The editor could not finish its feedback. Try a shorter passage.");
  }
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
    throw new HttpError(422, "ai_refused", "The writing service declined to edit this passage.");
  }
  try {
    return extractJson(choice?.message?.content ?? "");
  } catch {
    throw new HttpError(502, "ai_bad_output", "The editor returned unreadable feedback. Please try again.");
  }
}
