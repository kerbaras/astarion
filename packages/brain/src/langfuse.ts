import { createHash, randomUUID } from "node:crypto";
import { bareOrigin, privateOrigin } from "@astarion/sdk/network";
import { DmTracer, redact } from "./observability.js";
import type { TurnTrace } from "./observability.js";
import { tokenCost, tokenRates } from "./pricing.js";

type Generation = Extract<TurnTrace["observations"][number], { kind: "generation" }>;
type CostDetails = { input?: number; output?: number; total: number };

function generationCost(step: Generation): CostDetails | undefined {
  const usage = step.usage;
  if (!usage) return;
  if (usage.costUsd !== undefined) return { total: usage.costUsd };
  const rates = tokenRates(step.provider, step.model, step.parameters.service_tier);
  if (rates) return tokenCost(rates, usage.inputTokens, usage.outputTokens, usage.cachedTokens);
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

/** Langfuse Cloud's US and EU regions; anything else must stay on a private network. */
const cloudOrigins = new Set(["https://us.cloud.langfuse.com", "https://cloud.langfuse.com"]);

function langfuseOrigin(value?: string): string | undefined {
  const cloud = bareOrigin(value, ["https:"])?.origin;
  return cloud && cloudOrigins.has(cloud) ? cloud : privateOrigin(value);
}

type Attribute = { key: string; value: { stringValue: string } };

/** Langfuse reads every OTLP attribute value as a string; structured values travel as JSON. */
function attributes(values: Record<string, unknown>): Attribute[] {
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [
    { key, value: { stringValue: typeof value === "string" ? value : JSON.stringify(value) } },
  ]);
}

function prefixed(prefix: string, values: Record<string, unknown> = {}) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [`${prefix}.${key}`, value]));
}

const hexId = (seed: string, length: number) => createHash("sha256").update(seed).digest("hex").slice(0, length);

/** One complete OTLP span per observation, with the trace-wide name, session and metadata on each (Langfuse v4). */
function otlpTraces(turn: TurnTrace) {
  const traceId = turn.id && /^[0-9a-f]{32}$/.test(turn.id) ? turn.id : hexId(turn.id ?? randomUUID(), 32);
  const rootId = hexId(`${traceId}-root`, 16);
  const nanos = (millis: number) => `${BigInt(Math.round(millis)) * 1_000_000n}`;
  const generations = turn.observations.filter((step) => step.kind === "generation");
  const costs = new Map<Generation, CostDetails>();
  for (const step of generations) {
    const cost = generationCost(step);
    if (cost) costs.set(step, cost);
  }
  const traceWide = {
    "langfuse.trace.name": turn.name, "langfuse.session.id": turn.sessionId,
    ...prefixed("langfuse.trace.metadata", turnMetadata(generations, costs)),
  };
  const span = (
    spanId: string, parentSpanId: string | undefined, { name, start, end, input, output, failed }: TurnTrace["observations"][number] | TurnTrace,
    observation: Record<string, unknown>,
  ) => ({
    traceId, spanId, ...(parentSpanId && { parentSpanId }), name, kind: 1,
    startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(end || turn.end),
    attributes: attributes({
      ...traceWide, "langfuse.observation.input": input, "langfuse.observation.output": output,
      ...(failed && { "langfuse.observation.level": "ERROR" }),
      ...(!end && {
        "langfuse.observation.level": "WARNING",
        "langfuse.observation.status_message": "Still running when the turn ended (reopened by a newer message).",
      }),
      ...observation,
    }),
    status: { code: failed ? 2 : 1 },
  });
  const spans = [
    span(rootId, undefined, turn, { "langfuse.observation.type": "span" }),
    ...turn.observations.map((step, index) => {
      const spanId = hexId(`${traceId}-step-${index + 1}`, 16);
      if (step.kind === "tool") {
        return span(spanId, rootId, step, {
          "langfuse.observation.type": "tool", ...prefixed("langfuse.observation.metadata", { step: index + 1, callId: step.callId }),
        });
      }
      const usage = step.usage;
      const cached = usage?.cachedTokens;
      const reasoning = usage?.reasoningTokens;
      const costDetails = costs.get(step);
      return span(spanId, rootId, step, {
        "langfuse.observation.type": "generation", "langfuse.observation.model.name": step.model,
        "langfuse.observation.model.parameters": step.parameters,
        ...prefixed("langfuse.observation.metadata", {
          step: index + 1, provider: step.provider, tools: step.tools, reasoningSummary: step.reasoningSummary,
          costSource: costDetails && (usage?.costUsd === undefined ? "estimate" : "provider"),
        }),
        ...(usage && { "langfuse.observation.usage_details": {
          input: usage.inputTokens - (cached ?? 0), output: usage.outputTokens - (reasoning ?? 0),
          total: usage.inputTokens + usage.outputTokens,
          ...(cached !== undefined && { input_cached: cached }),
          ...(reasoning !== undefined && { output_reasoning: reasoning }),
        } }),
        ...(costDetails && { "langfuse.observation.cost_details": costDetails }),
      });
    }),
  ];
  return { resourceSpans: [{
    resource: { attributes: attributes({ "service.name": "astarion" }) },
    scopeSpans: [{ scope: { name: "astarion" }, spans }],
  }] };
}

export function langfuseExporter(env: NodeJS.ProcessEnv = process.env) {
  const { LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY } = env;
  if (LANGFUSE_HOST === undefined && LANGFUSE_PUBLIC_KEY === undefined && LANGFUSE_SECRET_KEY === undefined) return;
  const origin = langfuseOrigin(LANGFUSE_HOST);
  if (!origin || !LANGFUSE_PUBLIC_KEY?.trim() || !LANGFUSE_SECRET_KEY?.trim()) {
    throw new Error("Set LANGFUSE_HOST to Langfuse Cloud, a loopback or Tailscale IPv4 origin, or a private service and set both project keys.");
  }
  const secrets = Object.entries(env)
    .flatMap(([name, value]) => /(?:_API_KEY|_SECRET_KEY|_PUBLIC_KEY|_TOKEN|_PASSWORD)$/.test(name) && value ? [value] : [])
    .sort((a, b) => b.length - a.length);
  const authorization = `Basic ${Buffer.from(`${LANGFUSE_PUBLIC_KEY}:${LANGFUSE_SECRET_KEY}`).toString("base64")}`;
  return async (turn: TurnTrace) => {
    const response = await fetch(`${origin}/api/public/otel/v1/traces`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
      headers: { "content-type": "application/json", "x-langfuse-ingestion-version": "4", authorization },
      body: JSON.stringify(otlpTraces(redact(turn, secrets))),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Langfuse ingestion failed (HTTP ${response.status}).`);
    }
    const { partialSuccess } = await response.json().catch(() => ({})) as { partialSuccess?: { rejectedSpans?: number | string } };
    if (Number(partialSuccess?.rejectedSpans ?? 0) > 0) throw new Error("Langfuse rejected trace spans.");
  };
}

export function configureLangfuse(
  env: NodeJS.ProcessEnv = process.env, warn: (message: string) => void = console.warn,
): DmTracer | undefined {
  let exportTurn;
  try {
    exportTurn = langfuseExporter(env);
  } catch {
    warn("Langfuse disabled: set LANGFUSE_HOST to Langfuse Cloud, a loopback or Tailscale IPv4 origin, or a private service and set both project keys.");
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
