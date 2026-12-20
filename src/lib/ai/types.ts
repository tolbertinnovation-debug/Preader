export type ModelSegmentOutput = {
  id: string;
  revised: string;
  changes: string;
  meaning_risk: "none" | "low" | "high";
  risk_note: string;
};

export type RewriteCall = {
  instructions: string;
  input: string;
  signal: AbortSignal;
};

export interface Provider {
  model: string;
  /** Batches this provider can take at once; the orchestrator's default is 3. */
  maxConcurrency?: number;
  rewrite(call: RewriteCall): Promise<ModelSegmentOutput[]>;
  embed(texts: string[], signal: AbortSignal): Promise<number[][] | null>;
  /** One JSON answer matching `schema`, for the Editor's assessment and report. */
  structured?(call: RewriteCall, name: string, schema: Record<string, unknown>): Promise<unknown>;
}

/** Thrown when the response was cut off; the caller can split the batch and retry. */
export class IncompleteError extends Error {}
