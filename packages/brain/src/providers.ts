import { Agent, fetch as undiciFetch } from "undici";
import { ProviderRejection, withActionIntentCheck } from "./model.js";
import type { DmModel, ToolCall } from "./model.js";
import { observeGeneration } from "./observability.js";

export type RequestInterceptor = <T>(
  body: string, send: (signal?: AbortSignal) => Promise<T>,
) => Promise<T>;

export { ProviderRejection };

// A local model can read a long prompt for minutes before sending headers, past fetch's 300 s headers timeout;
// its requests are bounded by their own deadline instead.
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

async function request(
  url: string, headers: Record<string, string>, body: object, provider: string, intercept?: RequestInterceptor, timeoutMs = 45_000,
  local = false,
) {
  const encoded = JSON.stringify(body);
  const send = async (signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const init = {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: encoded, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    };
    const response = local ? await undiciFetch(url, { ...init, dispatcher: patient }) : await fetch(url, init);
    if (!response.ok) throw new ProviderRejection(`${provider}: HTTP ${response.status}`, `HTTP ${response.status}`);
    return response.json();
  };
  return intercept ? intercept(encoded, send) : send();
}

type GeminiPart = {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name: string; args?: object };
};

export const defaultGeminiModel = "gemini-3.1-flash-lite";
export const defaultOpenAiModel = "gpt-4.1-mini";

export function gemini(key: string, model = defaultGeminiModel): DmModel {
  const parameters = { temperature: 0.2, maxOutputTokens: 800 };
  const thinking = model === defaultGeminiModel ? { thinkingLevel: "MINIMAL" } : undefined;
  return withActionIntentCheck({
    generate: observeGeneration("Gemini", model, { ...parameters, ...thinking }, async (system, messages, tools) => {
      const contents: { role: string; parts: unknown[] }[] = [];
      for (const message of messages) {
        if (message.role === "assistant") {
          contents.push(message.reply.providerData as { role: string; parts: GeminiPart[] });
        } else if (message.role === "user") {
          contents.push({ role: "user", parts: [{ text: message.text }] });
        } else {
          const part = { functionResponse: {
            name: message.call.name, ...(message.call.id && { id: message.call.id }), response: message.result,
          } };
          const last = contents.at(-1);
          if (last?.role === "user") last.parts.push(part);
          else contents.push({ role: "user", parts: [part] });
        }
      }
      const data = await request(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        { "x-goog-api-key": key },
        {
          systemInstruction: { parts: [{ text: system }] }, contents,
          ...(tools.length && { tools: [{ functionDeclarations: tools.map(({ name, description, parameters }) => ({
            name, description, parametersJsonSchema: parameters,
          })) }] }),
          generationConfig: { ...parameters, ...(thinking && { thinkingConfig: thinking }) },
        },
        "Gemini",
      );
      const candidate = data.candidates?.[0];
      const content: { role: string; parts: GeminiPart[] } | undefined = candidate?.content;
      if (!content?.parts?.length) throw new Error(`Gemini no devolvió contenido (${candidate?.finishReason ?? "sin respuesta"})`);
      const calls = content.parts.flatMap(({ functionCall: call }) =>
        call ? [{ id: call.id ?? "", name: call.name, args: call.args ?? {} }] : []);
      const usage = data.usageMetadata;
      const reasoningSummary = content.parts.flatMap((part) => part.thought && part.text ? [part.text] : []);
      return {
        providerData: content, calls, text: content.parts.filter((part) => !part.thought).map((part) => part.text ?? "").join(""),
        model: data.modelVersion,
        ...(reasoningSummary.length && { reasoningSummary }),
        ...(usage && { usage: {
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          cachedTokens: usage.cachedContentTokenCount,
          ...(usage.thoughtsTokenCount !== undefined && { reasoningTokens: usage.thoughtsTokenCount }),
        } }),
      };
    }),
  });
}

type OpenAiMessage = { content: string | null; refusal?: string; tool_calls?: {
  id: string; function: { name: string; arguments: string };
}[]; reasoning_details?: { type: string; summary?: string }[] };

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
export type ServiceTier = "default" | "priority";

export function openai(
  key: string, model = defaultOpenAiModel, reasoningEffort?: ReasoningEffort, intercept?: RequestInterceptor,
  serviceTier: ServiceTier = "default",
): DmModel {
  if (/^gpt-6\.\d+-sol(?:-|$)/u.test(model)) return openaiResponses(key, model, reasoningEffort, serviceTier, intercept);
  const chat = chatCompletions("OpenAI", "https://api.openai.com/v1/chat/completions", key, model, reasoningEffort,
    undefined, intercept, serviceTier);
  if (!reasoningEffort) return chat;
  const responses = openaiResponses(key, model, reasoningEffort, serviceTier, intercept);
  return withActionIntentCheck({
    generate(system, messages, tools) {
      const needsResponses = tools.length > 0
        || messages.some((message) => message.role === "tool"
          || (message.role === "assistant" && Array.isArray(message.reply.providerData)));
      return (needsResponses ? responses : chat).generate(system, messages, tools);
    },
  });
}

type ResponsesItem = { id?: string } & (
  | { type: "message"; content: ({ type: "output_text"; text: string } | { type: "refusal" })[] }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "reasoning"; encrypted_content?: string; summary?: { type: string; text?: string }[] }
);

export function openaiResponses(key: string, model: string, reasoningEffort?: ReasoningEffort,
  serviceTier: ServiceTier = "default", intercept?: RequestInterceptor, maxOutputTokens = 4096,
  format?: { name: string; schema: object }, timeoutMs?: number): DmModel {
  const parameters = { service_tier: serviceTier, max_output_tokens: maxOutputTokens };
  return withActionIntentCheck({
    generate: observeGeneration("OpenAI", model, {
      ...parameters, ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
    }, async (system, messages, tools) => {
      const data = await request("https://api.openai.com/v1/responses", { Authorization: `Bearer ${key}` }, {
        model, instructions: system, ...parameters,
        ...(reasoningEffort && { reasoning: { effort: reasoningEffort } }),
        ...(format && { text: { format: { ...format, type: "json_schema", strict: true } } }),
        store: false, include: ["reasoning.encrypted_content"],
        input: messages.flatMap<object>((message) => {
          if (message.role === "assistant") return message.reply.providerData as ResponsesItem[];
          if (message.role === "user") return [{ role: "user", content: message.text }];
          return [{ type: "function_call_output", call_id: message.call.id, output: JSON.stringify(message.result) }];
        }),
        ...(tools.length && { tools: tools.map((tool) => ({ ...tool, type: "function", strict: false })) }),
      }, "OpenAI Responses", intercept, timeoutMs);
      const output: ResponsesItem[] | undefined = data.output;
      const refused = output?.some((item) => item.type === "message" && item.content.some(({ type }) => type === "refusal"));
      if (refused || !output?.length || (data.status && data.status !== "completed")) {
        throw new ProviderRejection("OpenAI Responses no devolvió contenido", refused ? "refusal" : "empty response");
      }
      const calls: ToolCall[] = output.flatMap((item) => {
        if (item.type !== "function_call") return [];
        let args: unknown;
        try { args = JSON.parse(item.arguments); } catch { args = null; }
        return [{ id: item.call_id, name: item.name, args }];
      });
      const usage = data.usage;
      const reasoningTokens = usage?.output_tokens_details?.reasoning_tokens;
      const reasoningSummary = output.flatMap((item) => item.type === "reasoning"
        ? item.summary?.flatMap((part) => part.type === "summary_text" && part.text ? [part.text] : []) ?? [] : []);
      return {
        model: data.model,
        ...(reasoningSummary.length && { reasoningSummary }),
        providerData: output.map(({ id, ...item }) => item.type === "reasoning" ? { id, ...item } : item),
        calls, text: output.flatMap((item) => item.type === "message"
          ? item.content.flatMap((part) => part.type === "output_text" ? [part.text] : []) : []).join(""),
        ...(usage && { usage: {
          inputTokens: usage.input_tokens ?? 0,
          outputTokens: usage.output_tokens ?? 0,
          cachedTokens: usage.input_tokens_details?.cached_tokens,
          ...(reasoningTokens !== undefined && { reasoningTokens }),
        } }),
      };
    }),
  });
}

export function openrouter(
  key: string,
  model: string,
  reasoningEffort?: ReasoningEffort,
  routeProvider?: string,
): DmModel {
  return chatCompletions(
    "OpenRouter",
    "https://openrouter.ai/api/v1/chat/completions",
    key,
    model,
    reasoningEffort,
    routeProvider,
  );
}

/** An OpenAI-compatible Chat Completions server, such as a local Ollama (`http://127.0.0.1:11434/v1`). */
export function openaiCompatible(
  baseUrl: string, model: string, reasoningEffort?: ReasoningEffort, intercept?: RequestInterceptor, timeoutMs?: number,
): DmModel {
  return chatCompletions("Local", `${baseUrl.replace(/\/+$/u, "")}/chat/completions`, "local", model, reasoningEffort,
    undefined, intercept, undefined, timeoutMs, true);
}

function chatCompletions(
  provider: string,
  url: string,
  key: string,
  model: string,
  reasoningEffort?: ReasoningEffort,
  routeProvider?: string,
  intercept?: RequestInterceptor,
  serviceTier?: ServiceTier,
  timeoutMs?: number,
  local = false,
): DmModel {
  const parameters = {
    // Ollama and llama.cpp ignore `max_completion_tokens`.
    [local ? "max_tokens" : "max_completion_tokens"]: reasoningEffort ? 4096 : 800,
    ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
    ...(serviceTier && { service_tier: serviceTier }),
  };
  const route = routeProvider ? { only: [routeProvider], allow_fallbacks: false } : undefined;
  const traceParameters = { ...parameters, ...(route && { provider: JSON.stringify(route) }) };
  return withActionIntentCheck({
    generate: observeGeneration(provider, model, traceParameters, async (system, messages, tools) => {
      const data = await request(url, { Authorization: `Bearer ${key}` }, {
        model, ...parameters, ...(route && { provider: route }),
        messages: [{ role: "system", content: system }, ...messages.map((message) => {
          if (message.role === "user") return { role: "user", content: message.text };
          if (message.role === "assistant") return { ...message.reply.providerData as OpenAiMessage, role: "assistant" };
          return { role: "tool", tool_call_id: message.call.id, content: JSON.stringify(message.result) };
        })],
        ...(tools.length && { tools: tools.map((tool) => ({ type: "function", function: tool })) }),
      }, provider, intercept, timeoutMs, local);
      const reply: OpenAiMessage | undefined = data.choices?.[0]?.message;
      if (!reply || reply.refusal) {
        throw new ProviderRejection(`${provider} no devolvió contenido`, reply?.refusal ? "refusal" : "empty response");
      }
      const calls: ToolCall[] = (reply.tool_calls ?? []).map(({ id, function: call }) => {
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { args = null; }
        return { id, name: call.name, args };
      });
      const usage = data.usage;
      const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
      const costUsd = provider === "OpenRouter" && usage?.is_byok === true && Number.isFinite(usage.cost)
        ? usage.cost + (usage.cost_details?.upstream_inference_cost ?? 0)
        : usage?.cost;
      const reasoningSummary = reply.reasoning_details?.flatMap((part) =>
        part.type === "reasoning.summary" && part.summary ? [part.summary] : []) ?? [];
      return {
        model: data.model,
        ...(reasoningSummary.length && { reasoningSummary }),
        providerData: reply, calls, text: reply.content ?? "",
        ...(usage && { usage: {
          inputTokens: usage.prompt_tokens ?? 0,
          outputTokens: usage.completion_tokens ?? 0,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens,
          ...(reasoningTokens !== undefined && { reasoningTokens }),
          ...(Number.isFinite(costUsd) && costUsd >= 0 && { costUsd }),
        } }),
      };
    }),
  });
}
