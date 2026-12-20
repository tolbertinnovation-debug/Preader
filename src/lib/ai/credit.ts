/**
 * Names the AI service that produced a rewrite, from the model recorded with it. Grandpa AI's
 * terms ask apps to tell users that answers come from Grandpa AI. Safe for client components.
 */
export function aiCredit(model: string | null | undefined): string | null {
  if (!model) return null;
  if (model === "grandpa-ai") return "Grandpa AI";
  if (/llama/i.test(model)) return "Meta Llama";
  return null;
}
