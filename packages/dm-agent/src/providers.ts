import { withActionIntentCheck } from "./model.js";
import type { DmModel, ToolCall } from "./model.js";
import { observeGeneration } from "./observability.js";

async function request(url: string, headers: Record<string, string>, body: object, provider: string) {
  const response = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`${provider}: HTTP ${response.status}`);
  return response.json();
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
      return {
        providerData: content, calls, text: content.parts.filter((part) => !part.thought).map((part) => part.text ?? "").join(""),
        ...(usage && { usage: {
          inputTokens: usage.promptTokenCount ?? 0,
          outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          cachedTokens: usage.cachedContentTokenCount,
        } }),
      };
    }),
  });
}

type OpenAiMessage = { content: string | null; refusal?: string; tool_calls?: {
  id: string; function: { name: string; arguments: string };
}[] };

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export function openai(key: string, model = defaultOpenAiModel, reasoningEffort?: ReasoningEffort): DmModel {
  return chatCompletions("OpenAI", "https://api.openai.com/v1/chat/completions", key, model, reasoningEffort);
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
    routeProvider ? { provider: { only: [routeProvider], allow_fallbacks: false } } : undefined,
  );
}

function chatCompletions(
  provider: string,
  url: string,
  key: string,
  model: string,
  reasoningEffort?: ReasoningEffort,
  extra?: Record<string, unknown>,
): DmModel {
  const parameters = {
    max_completion_tokens: reasoningEffort ? 4096 : 800,
    ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
    ...extra,
  };
  return withActionIntentCheck({
    generate: observeGeneration(provider, model, parameters, async (system, messages, tools) => {
      const data = await request(url, { Authorization: `Bearer ${key}` }, {
        model, ...parameters,
        messages: [{ role: "system", content: system }, ...messages.map((message) => {
          if (message.role === "user") return { role: "user", content: message.text };
          if (message.role === "assistant") return { ...message.reply.providerData as OpenAiMessage, role: "assistant" };
          return { role: "tool", tool_call_id: message.call.id, content: JSON.stringify(message.result) };
        })],
        ...(tools.length && { tools: tools.map((tool) => ({ type: "function", function: tool })) }),
      }, provider);
      const reply: OpenAiMessage | undefined = data.choices?.[0]?.message;
      if (!reply || reply.refusal) throw new Error(`${provider} no devolvió contenido`);
      const calls: ToolCall[] = (reply.tool_calls ?? []).map(({ id, function: call }) => {
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { args = null; }
        return { id, name: call.name, args };
      });
      const usage = data.usage;
      return {
        providerData: reply, calls, text: reply.content ?? "",
        ...(usage && { usage: {
          inputTokens: usage.prompt_tokens ?? 0,
          outputTokens: usage.completion_tokens ?? 0,
          cachedTokens: usage.prompt_tokens_details?.cached_tokens,
        } }),
      };
    }),
  });
}
