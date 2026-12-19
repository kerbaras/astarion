import { AsyncLocalStorage } from "node:async_hooks";
import type { DmModel, Message, Reply, Tool, ToolCall } from "./model.js";

type Role = "brain" | "narrator" | "storyteller" | "cartographer" | "rulekeeper" | "action-intent" | "travel-intent" | "group-speech" | "prose-gate";
type Observation = {
  name: string;
  start: number;
  end: number;
  input: unknown;
  output?: unknown;
  failed?: boolean;
};
type Generation = Observation & {
  kind: "generation";
  provider: string;
  model: string;
  parameters: Record<string, string | number>;
  tools: readonly Tool[];
  usage?: Reply["usage"];
  reasoningSummary?: Reply["reasoningSummary"];
};
type ToolSpan = Observation & { kind: "tool"; callId: string };
export type TurnTrace = Observation & {
  id?: string;
  sessionId: string;
  observations: (Generation | ToolSpan)[];
};
export type TraceExporter = (trace: TurnTrace) => void | Promise<void>;

type TraceScope = { trace: TurnTrace; role: Role; fallbackIds: Map<ToolCall, string> };
const scope = new AsyncLocalStorage<TraceScope>();
const redacted = "[REDACTED]";

export function redact(trace: TurnTrace, secrets: readonly string[]): TurnTrace {
  const scrub = (value: string) => secrets.reduce((text, secret) => text.replaceAll(secret, redacted), value);
  return JSON.parse(JSON.stringify(trace, (key, value: unknown) => {
    if (/^(authorization|cookie|setcookie|(?:xgoog)?apikey|secretkey|password|accesstoken)$/i.test(key.replace(/[-_]/g, ""))) {
      return redacted;
    }
    if (typeof value === "string") return scrub(value);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [scrub(name), item]));
    }
    return value;
  }));
}

export class DmTracer {
  constructor(readonly send: TraceExporter, private readonly secrets: readonly string[] = []) {}

  async turn(sessionId: string, input: unknown, play: () => Promise<string>): Promise<string> {
    const trace: TurnTrace = { name: "dm.turn", sessionId, start: Date.now(), end: 0, input, observations: [] };
    try {
      const result = await scope.run({ trace, role: "brain", fallbackIds: new Map() }, play);
      trace.output = result;
      return result;
    } catch (error) {
      trace.failed = true;
      throw error;
    } finally {
      trace.end = Date.now();
      void Promise.resolve().then(() => this.send(redact(trace, this.secrets))).catch(() => {});
    }
  }
}

export function withModelRole<T>(role: Role, call: () => T): T {
  const active = scope.getStore();
  return active ? scope.run({ ...active, role }, call) : call();
}

function traceCallId(call: ToolCall, fallbackIds: TraceScope["fallbackIds"]) {
  if (call.id) return call.id;
  let id = fallbackIds.get(call);
  if (id === undefined) {
    id = `call_astarion_${fallbackIds.size + 1}`;
    fallbackIds.set(call, id);
  }
  return id;
}

function completion(reply: Reply, fallbackIds: TraceScope["fallbackIds"]) {
  return {
    role: "assistant",
    content: reply.text ?? "",
    ...(reply.calls?.length && { tool_calls: reply.calls.map((call) => ({
      id: traceCallId(call, fallbackIds),
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    })) }),
  };
}

export function observeGeneration(
  provider: string, model: string, parameters: Generation["parameters"], generate: DmModel["generate"],
): DmModel["generate"] {
  return (system, messages, tools) => {
    const active = scope.getStore();
    if (!active) return generate(system, messages, tools);
    return recordGeneration(active, provider, model, parameters, system, messages, tools, generate);
  };
}

async function recordGeneration(
  { trace, role, fallbackIds }: TraceScope,
  provider: string, model: string, parameters: Generation["parameters"],
  system: string, messages: readonly Message[], tools: readonly Tool[], generate: DmModel["generate"],
): Promise<Reply> {
  const generation: Generation = {
    kind: "generation", name: role, provider, model, parameters, tools,
    start: Date.now(), end: 0, input: undefined,
  };
  trace.observations.push(generation);
  try {
    generation.input = [{ role: "system", content: system }, ...messages.map((message) => {
      if (message.role === "user") return { role: "user", content: message.text };
      if (message.role === "assistant") return completion(message.reply, fallbackIds);
      return { role: "tool", tool_call_id: traceCallId(message.call, fallbackIds), content: JSON.stringify(message.result) };
    })];
  } catch { /* Keep malformed telemetry out of the model path. */ }
  try {
    const reply = await generate(system, messages, tools);
    generation.usage = reply.usage;
    generation.model = reply.model || model;
    generation.reasoningSummary = reply.reasoningSummary;
    try { generation.output = completion(reply, fallbackIds); } catch { /* Keep the original reply. */ }
    return reply;
  } catch (error) {
    generation.failed = true;
    throw error;
  } finally {
    generation.end = Date.now();
  }
}

export function observeTool<T>(call: ToolCall, run: () => T): T {
  const active = scope.getStore();
  if (!active) return run();
  const tool: ToolSpan = {
    kind: "tool", name: call.name, callId: call.id, start: Date.now(), end: 0, input: call.args,
  };
  active.trace.observations.push(tool);
  const settle = (result: unknown) => {
    tool.output = result;
    tool.failed = typeof result === "object" && result !== null && "ok" in result && result.ok === false;
    tool.end = Date.now();
  };
  const fail = (error: unknown): never => {
    tool.failed = true;
    tool.end = Date.now();
    throw error;
  };
  let result: T;
  try {
    result = run();
  } catch (error) {
    return fail(error);
  }
  if (result instanceof Promise) {
    return result.then((value: unknown) => {
      settle(value);
      return value;
    }, fail) as T;
  }
  settle(result);
  return result;
}
