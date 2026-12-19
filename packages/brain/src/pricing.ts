// USD per million uncached input, cached input, and output tokens (including reasoning).
// Sol/Terra: sim/sol-speed-cost.mjs. Flash-Lite: Google Gemini API standard text pricing.
const standardRates = new Map<string, readonly [number, number, number]>([
  ["OpenAI/gpt-6.2-sol", [2, 0.1, 10]],
  ["OpenAI/gpt-6.1-sol", [2, 0.1, 10]],
  ["OpenAI/gpt-6.1-terra", [1, 0.05, 5]],
  ["OpenAI/gpt-4.1-mini", [0.4, 0.1, 1.6]],
  ["Gemini/gemini-3.1-flash-lite", [0.25, 0.025, 1.5]],
]);
// OpenAI Fast mode (`service_tier: "priority"`, formerly Priority processing): OpenAI API pricing page.
const priorityRates = new Map<string, readonly [number, number, number]>([
  ["OpenAI/gpt-6.2-sol", [4, 0.2, 20]],
  ["OpenAI/gpt-6.1-sol", [4, 0.2, 20]],
  ["OpenAI/gpt-6.1-terra", [2, 0.1, 10]],
]);

// USD per million audio input, text (prompt) input, and output tokens: OpenAI speech-to-text pricing.
const transcriptionRates = new Map<string, readonly [number, number, number]>([
  ["gpt-4o-transcribe", [6, 2.5, 10]],
]);

export function transcriptionCost(model: string, audioTokens: number, textTokens: number, outputTokens: number) {
  const rates = transcriptionRates.get(model);
  if (!rates) throw new Error(`No standard rate for ${model}`);
  const [audioRate, textRate, outputRate] = rates;
  return (audioTokens * audioRate + textTokens * textRate + outputTokens * outputRate) / 1_000_000;
}

export function tokenRates(provider: string, model: string, serviceTier?: string | number) {
  const alias = model.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
  return (serviceTier === "priority" ? priorityRates : standardRates).get(`${provider}/${alias}`);
}

export function tokenCost(
  [inputRate, cachedRate, outputRate]: NonNullable<ReturnType<typeof tokenRates>>,
  inputTokens: number, outputTokens: number, cached = 0,
) {
  const input = (inputTokens - cached) * inputRate + cached * cachedRate;
  const output = outputTokens * outputRate;
  return { input: input / 1_000_000, output: output / 1_000_000, total: (input + output) / 1_000_000 };
}
