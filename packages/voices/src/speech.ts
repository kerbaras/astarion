import { providerEndpoint } from "@astarion/sdk/gateway";
import { ProviderRejection } from "@astarion/sdk/model";

/** Transcribes one held push-to-talk clip. Audio stays in memory and is never stored or logged. */
export type Transcriber = (audio: Blob, names: readonly string[]) => Promise<string>;

/** Charges each clip against a spend cap: reserves the estimate, then settles what the call reports it cost. */
export type TranscriptionMeter = {
  meter<T>(role: "transcription", model: string, reservedUsd: number, send: () => Promise<{ value: T; usd: number }>): Promise<T>;
};

export const transcriptionModel = "gpt-4o-transcribe";
export const maxAudioBytes = 4 * 1024 * 1024;
/** Held against the host spend cap per clip until OpenAI reports its usage: about five minutes of speech and its transcript. */
export const transcriptionReserveUsd = 0.05;

const extensions = new Map([
  ["audio/webm", "webm"], ["audio/ogg", "ogg"], ["audio/mp4", "mp4"], ["audio/mpeg", "mp3"], ["audio/wav", "wav"],
]);

/** The file extension OpenAI expects for a browser recording's MIME type, or undefined when unsupported. */
export function audioExtension(contentType: string | undefined) {
  return extensions.get(contentType?.split(";")[0].trim().toLowerCase() ?? "");
}

const promptLead = "Un jugador le habla al director en una partida de rol en español rioplatense.";

function transcriptionPrompt(names: readonly string[]) {
  return `${promptLead}${names.length ? ` Personajes: ${names.join(", ")}.` : ""}`;
}

function words(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function longestSharedRun(a: readonly string[], b: readonly string[]) {
  let longest = 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const current = new Array<number>(b.length + 1).fill(0);
    b.forEach((other, j) => {
      if (word === other) longest = Math.max(longest, current[j + 1] = previous[j] + 1);
    });
    previous = current;
  }
  return longest;
}

/**
 * Whether a transcript is the model reading its own prompt back, as it can on a silent clip: no words, a stretch of
 * the prompt word for word, accents aside (OpenAI may mark a read-back with "context:"), or mostly prompt words, five
 * of them in a row.
 */
function echoesPrompt(text: string, prompt: string) {
  const heard = words(text).filter((word) => word !== "context");
  const said = words(prompt);
  const shared = heard.filter((word) => said.includes(word)).length;
  const run = longestSharedRun(heard, said);
  return run === heard.length || (shared / heard.length >= 0.8 && run >= 5);
}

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

type Usage = { input_tokens?: number; output_tokens?: number; input_token_details?: { audio_tokens?: number; text_tokens?: number } };

/** What a transcription cost by its reported usage; the full reservation when OpenAI omits it. */
function usageCost(model: string, usage: Usage | undefined) {
  const { audio_tokens: audio, text_tokens: text = 0 } = usage?.input_token_details ?? {};
  const output = usage?.output_tokens;
  if (typeof audio !== "number" || typeof output !== "number") return transcriptionReserveUsd;
  return transcriptionCost(model, audio, text, output);
}

/** OpenAI speech-to-text; with a host budget, each clip is charged against the same spend cap as the director. */
export function openaiTranscriber(apiKey: string, budget?: TranscriptionMeter, model = transcriptionModel): Transcriber {
  const { baseUrl, key } = providerEndpoint("openai", apiKey);
  const url = `${baseUrl}/audio/transcriptions`;
  const transcribe = async (audio: Blob, names: readonly string[]) => {
    const extension = audioExtension(audio.type);
    if (!extension) throw new Error(`Unsupported audio type: ${audio.type}`);
    const form = new FormData();
    form.set("file", audio, `jugada.${extension}`);
    form.set("model", model);
    form.set("language", "es");
    form.set("response_format", "json");
    const prompt = transcriptionPrompt(names);
    form.set("prompt", prompt);
    const response = await fetch(url, {
      method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new ProviderRejection(`OpenAI transcription: HTTP ${response.status}`, `HTTP ${response.status}`);
    const { text, usage } = await response.json() as { text?: unknown; usage?: Usage };
    const heard = typeof text === "string" ? text.trim() : "";
    return { value: echoesPrompt(heard, prompt) ? "" : heard, usd: usageCost(model, usage) };
  };
  return async (audio, names) => budget
    ? budget.meter("transcription", model, transcriptionReserveUsd, () => transcribe(audio, names))
    : (await transcribe(audio, names)).value;
}
