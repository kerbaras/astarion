import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { DmTracer, redact } from "./observability.js";
import type { TurnTrace } from "./observability.js";

type Generation = Extract<TurnTrace["observations"][number], { kind: "generation" }>;
type CostDetails = { input?: number; output?: number; total: number };

// USD per million uncached input, cached input, and output tokens (including reasoning).
// Sol/Terra: sim/sol-speed-cost.mjs. Flash-Lite: Google Gemini API standard text pricing.
const standardRates = new Map([
  ["OpenAI/gpt-6.2-sol", [2, 0.1, 10]],
  ["OpenAI/gpt-6.1-sol", [2, 0.1, 10]],
  ["OpenAI/gpt-6.1-terra", [1, 0.05, 5]],
  ["OpenAI/gpt-4.1-mini", [0.4, 0.1, 1.6]],
  ["Gemini/gemini-3.1-flash-lite", [0.25, 0.025, 1.5]],
]);

function generationCost(step: Generation): CostDetails | undefined {
  const usage = step.usage;
  if (!usage) return;
  if (usage.costUsd !== undefined) return { total: usage.costUsd };
  const model = step.model.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
  const rates = standardRates.get(`${step.provider}/${model}`);
  if (!rates) return;
  const [inputRate, cachedRate, outputRate] = step.parameters.service_tier === "priority" && /-sol$/u.test(model)
    ? [4, 0.2, 20] : rates;
  const cached = usage.cachedTokens ?? 0;
  const input = (usage.inputTokens - cached) * inputRate + cached * cachedRate;
  const output = usage.outputTokens * outputRate;
  return { input: input / 1_000_000, output: output / 1_000_000, total: (input + output) / 1_000_000 };
}

function turnMetadata(generations: readonly Generation[], costs: ReadonlyMap<Generation, CostDetails>) {
  if (!generations.length) return;
  const brain = generations.find((step) => step.name === "brain") ?? generations[0];
  const knownCostUsd = [...costs.values()].reduce((sum, cost) => sum + cost.total, 0);
  return {
    model: brain.model, provider: brain.provider,
    llmRounds: generations.length, brainRounds: generations.filter((step) => step.name === "brain").length,
    pricedCalls: costs.size,
    ...(costs.size === generations.length ? { totalCostUsd: knownCostUsd } : costs.size ? { knownCostUsd } : {}),
  };
}

function privateOrigin(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash) return;
    const ip = isIP(url.hostname) === 4 ? url.hostname.split(".").map(Number) : [];
    const tailnet = ip.length === 4 && ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127;
    const serviceName = /^[a-z0-9_-]+$/.test(url.hostname);
    if (serviceName || url.hostname === "[::1]" || ip[0] === 127 || tailnet) return url.origin;
  } catch { /* Invalid origin. */ }
}

function ingestionBatch(turn: TurnTrace) {
  const traceId = turn.id ?? randomUUID();
  const rootId = turn.id ? `${traceId}-root` : randomUUID();
  const time = (millis: number) => new Date(millis).toISOString();
  const timestamp = time(Date.now());
  const event = (type: string, body: object) => ({ type, id: randomUUID(), timestamp, body });
  const observation = ({ name, start, end, input, output, failed }: TurnTrace["observations"][number] | TurnTrace) => ({
    traceId, name, startTime: time(start), endTime: time(end), input, output, ...(failed && { level: "ERROR" }),
  });
  const generations = turn.observations.filter((step) => step.kind === "generation");
  const costs = new Map<Generation, CostDetails>();
  for (const step of generations) {
    const cost = generationCost(step);
    if (cost) costs.set(step, cost);
  }
  const metadata = turnMetadata(generations, costs);
  return [
    event("trace-create", {
      id: traceId, name: turn.name, sessionId: turn.sessionId, timestamp: time(turn.start), input: turn.input, output: turn.output,
      ...(metadata && { metadata }),
    }),
    event("span-create", { ...observation(turn), id: rootId }),
    ...turn.observations.map((step, index) => {
      const id = turn.id ? `${traceId}-step-${index + 1}` : randomUUID();
      const common = { ...observation(step), id, parentObservationId: rootId };
      if (step.kind === "tool") {
        return event("span-create", { ...common, metadata: { step: index + 1, callId: step.callId } });
      }
      const usage = step.usage;
      const cached = usage?.cachedTokens;
      const reasoning = usage?.reasoningTokens;
      const costDetails = costs.get(step);
      return event("generation-create", {
        ...common, model: step.model, modelParameters: step.parameters,
        metadata: {
          step: index + 1, provider: step.provider, tools: step.tools,
          ...(step.reasoningSummary && { reasoningSummary: step.reasoningSummary }),
          ...(costDetails && { costSource: usage?.costUsd === undefined ? "estimate" : "provider" }),
        },
        ...(usage && { usageDetails: {
          input: usage.inputTokens - (cached ?? 0), output: usage.outputTokens - (reasoning ?? 0),
          total: usage.inputTokens + usage.outputTokens,
          ...(cached !== undefined && { input_cached: cached }),
          ...(reasoning !== undefined && { output_reasoning: reasoning }),
        } }),
        ...(costDetails && { costDetails }),
      });
    }),
  ];
}

export function langfuseExporter(env: NodeJS.ProcessEnv = process.env) {
  const { LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY } = env;
  if (LANGFUSE_HOST === undefined && LANGFUSE_PUBLIC_KEY === undefined && LANGFUSE_SECRET_KEY === undefined) return;
  const origin = privateOrigin(LANGFUSE_HOST);
  if (!origin || !LANGFUSE_PUBLIC_KEY?.trim() || !LANGFUSE_SECRET_KEY?.trim()) {
    throw new Error("Set LANGFUSE_HOST to a loopback origin, Tailscale IPv4 origin, or private service name and set both project keys.");
  }
  const secrets = Object.entries(env)
    .flatMap(([name, value]) => /(?:_API_KEY|_SECRET_KEY|_PUBLIC_KEY|_TOKEN|_PASSWORD)$/.test(name) && value ? [value] : [])
    .sort((a, b) => b.length - a.length);
  const authorization = `Basic ${Buffer.from(`${LANGFUSE_PUBLIC_KEY}:${LANGFUSE_SECRET_KEY}`).toString("base64")}`;
  return async (turn: TurnTrace) => {
    const response = await fetch(`${origin}/api/public/ingestion`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify({ batch: ingestionBatch(redact(turn, secrets)) }),
    });
    if (response.status === 207) {
      const { errors } = await response.json() as { errors?: unknown[] };
      if (errors?.length) throw new Error("Langfuse rejected ingestion events.");
    } else {
      await response.body?.cancel();
      if (!response.ok) throw new Error(`Langfuse ingestion failed (HTTP ${response.status}).`);
    }
  };
}

export function configureLangfuse(
  env: NodeJS.ProcessEnv = process.env, warn: (message: string) => void = console.warn,
): DmTracer | undefined {
  let exportTurn;
  try {
    exportTurn = langfuseExporter(env);
  } catch {
    warn("Langfuse disabled: set LANGFUSE_HOST to a loopback origin, Tailscale IPv4 origin, or private service name and set both project keys.");
    return;
  }
  if (!exportTurn) return;
  let warned = false;
  return new DmTracer(async (turn) => {
    try {
      await exportTurn(turn);
    } catch {
      if (!warned) warn("Langfuse export failed; the game continues without this trace.");
      warned = true;
    }
  });
}
