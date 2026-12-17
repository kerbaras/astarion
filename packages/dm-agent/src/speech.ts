import { ProviderRejection } from "./providers.js";

/** Transcribes one held push-to-talk clip. Audio stays in memory and is never stored or logged. */
export type Transcriber = (audio: Blob, names: readonly string[]) => Promise<string>;

export const transcriptionModel = "gpt-4o-transcribe";
export const maxAudioBytes = 4 * 1024 * 1024;

const extensions = new Map([
  ["audio/webm", "webm"], ["audio/ogg", "ogg"], ["audio/mp4", "mp4"], ["audio/mpeg", "mp3"], ["audio/wav", "wav"],
]);

/** The file extension OpenAI expects for a browser recording's MIME type, or undefined when unsupported. */
export function audioExtension(contentType: string | undefined) {
  return extensions.get(contentType?.split(";")[0].trim().toLowerCase() ?? "");
}

export function openaiTranscriber(key: string, model = transcriptionModel): Transcriber {
  return async (audio, names) => {
    const extension = audioExtension(audio.type);
    if (!extension) throw new Error(`Unsupported audio type: ${audio.type}`);
    const form = new FormData();
    form.set("file", audio, `jugada.${extension}`);
    form.set("model", model);
    form.set("language", "es");
    form.set("response_format", "json");
    form.set("prompt", `Un jugador le habla al director en una partida de rol en español rioplatense.${
      names.length ? ` Personajes: ${names.join(", ")}.` : ""}`);
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new ProviderRejection(`OpenAI transcription: HTTP ${response.status}`, `HTTP ${response.status}`);
    const { text } = await response.json() as { text?: unknown };
    return typeof text === "string" ? text.trim() : "";
  };
}
