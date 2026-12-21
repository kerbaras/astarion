import { providerEndpoint } from "@astarion/sdk/gateway";
import { deliveryCues } from "@astarion/narrator/spoken-segments";
import type { DeliveryCue, SpokenSegment } from "@astarion/narrator/spoken-segments";

/**
 * Every clip uses this one model, so a voice keeps its timbre whether or not a line carries a cue;
 * it performs audio tags on our professional voice clones (eleven_v3 read `[whispers]` lines at full voice).
 */
const MODEL_ID = "eleven_v4_turbo";
/** The ElevenLabs account's concurrent request limit; more requests are rejected with HTTP 429. */
const MAX_CONCURRENT_REQUESTS = 5;

export const DEFAULT_NARRATOR_VOICE_ID = "W48EpZKz6eizt72PKBn8";
export const DEFAULT_NPC_CAST: readonly string[] = [
  "LpFgGZKnqzZNQYkCyARb", "5QBvsPE0xvNJervBOXBu", "sRJO39TFBL0JSuZYwaTn",
  "0LdgqX7HWxqwl7GGMBS4", "Hw05DSJqSd5iZ9AswbcE", "yA5jrK1S9cpCAojBYyMu",
  "AvFwmpNEfWWu5mtNDqhH", "h60rOzgfLmYsntfqgGu2", "5cAEl5pmt1KzVALYwoXh",
  "gejACoqUA2q5h7WcVcrt", "eTpsK4oNOlqbgrysCAFj", "cZyzRbtZfuASNxoPNGit",
  "1109HrZokF5kFYLOwVM4", "txi9LWuE8tUdrmjnPriY", "ZxwBjAVRQs7nFLdaWAy9",
  "IF7mT3AwLR3Ujpny8Lb3", "qMrN8JqDfmCF34vcwzJ7", "z1hfwY8uinQWlOXV5xg3",
  "yMhqpZJFh8fgHlD9IYOy", "AYsCmpDhPcHnzDaY1aUt", "laldjpULk2bQUHATxZoS",
  "MGGTGrV62sRHdmd7Jywh", "r6LPHDJdODV14IiyK4z4", "g7zVL4nBvxHZG9QXy1mM",
  "S0ZwT9UrXW0aXD1IpCkF",
];

export type VoiceCastingOptions = {
  narratorVoiceId?: string;
  npcVoices?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  cast?: readonly string[];
};

const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{2,64}$/u;

export function normalizeVoiceId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.toLowerCase() === "placeholder" || !VOICE_ID_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export function castNarration(
  entries: readonly { speech?: readonly SpokenSegment[]; recipients?: readonly string[] }[],
  options?: VoiceCastingOptions,
) {
  const narrator = normalizeVoiceId(options?.narratorVoiceId) ?? DEFAULT_NARRATOR_VOICE_ID;
  const explicit = new Map<string, string>();
  const rawNpcVoices = options?.npcVoices;
  if (rawNpcVoices) {
    const pairs = rawNpcVoices instanceof Map ? [...rawNpcVoices.entries()] : Object.entries(rawNpcVoices);
    for (const [npcId, voiceId] of pairs) {
      const usable = normalizeVoiceId(voiceId);
      if (usable && usable !== narrator) explicit.set(npcId, usable);
    }
  }
  const reserved = new Set<string>([narrator, ...explicit.values()]);
  const baseCast = options?.cast ?? DEFAULT_NPC_CAST;
  const preferred = baseCast.filter((id) => !reserved.has(id));
  const pool = preferred.length ? preferred : baseCast.filter((id) => id !== narrator);
  const voices = new Map<string, string | undefined>();
  let autoIndex = 0;
  for (const { speech, recipients } of entries) {
    if (recipients) continue;
    for (const { npcId } of speech ?? []) {
      if (!npcId || voices.has(npcId)) continue;
      const assigned = explicit.get(npcId) ?? (pool.length ? pool[autoIndex++ % pool.length] : undefined);
      voices.set(npcId, assigned);
    }
  }
  return (npcId?: string) => npcId ? voices.get(npcId) : narrator;
}

export function createNarrationAudio(
  apiKey: string,
  fetcher: typeof fetch = fetch,
  maxCharacters = 100_000,
  maxRetainedBytes = 32_000_000,
  /** Counted from when a clip is requested, queue wait included, so it ends before the browser stops waiting at 15 s. */
  timeoutMs = 12_000,
) {
  const { baseUrl, key, viaGateway } = providerEndpoint("elevenlabs", apiKey);
  // The gateway authenticates its own virtual key and adds the ElevenLabs key itself.
  const auth: Record<string, string> = viaGateway ? { authorization: `Bearer ${key}` } : { "xi-api-key": key };
  const clips = new Map<string, Promise<Buffer | null>>();
  const retainedSizes = new Map<string, number>();
  let remaining = maxCharacters;
  let retained = 0;
  let active = 0;
  const queued: (() => void)[] = [];
  const acquire = async () => {
    if (active < MAX_CONCURRENT_REQUESTS) active++;
    else await new Promise<void>((resolve) => queued.push(resolve));
  };
  const release = () => {
    const next = queued.shift();
    if (next) next();
    else active--;
  };
  const synthesize = async (voice: string, input: string, id: string, signal: AbortSignal) => {
    const response = await fetcher(`${baseUrl}/text-to-speech/${voice}/stream?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ text: input, model_id: MODEL_ID, language_code: "es" }),
      signal,
      redirect: "error",
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > 1_000_000) return null;
      chunks.push(Buffer.from(chunk));
    }
    if (!length || length > maxRetainedBytes) return null;
    while (retained + length > maxRetainedBytes && retainedSizes.size > 0) {
      const oldest = retainedSizes.keys().next().value;
      if (oldest === undefined) break;
      retained -= retainedSizes.get(oldest) ?? 0;
      retainedSizes.delete(oldest);
      clips.delete(oldest);
    }
    retainedSizes.set(id, length);
    retained += length;
    return Buffer.concat(chunks);
  };
  /** Clips are cached by what is spoken, so a clip synthesized before a client asks serves the published segment. */
  return (voice: string, text: string, { delivery }: { delivery?: DeliveryCue } = {}) => {
    const cue = delivery && deliveryCues.includes(delivery) ? delivery : undefined;
    const prose = text.replace(/[\[\]]/gu, "");
    const input = cue ? `[${cue}] ${prose}` : prose;
    const id = JSON.stringify([voice, input]);
    const cached = clips.get(id);
    if (cached) {
      const size = retainedSizes.get(id);
      if (size !== undefined) {
        retainedSizes.delete(id);
        retainedSizes.set(id, size);
      }
      return cached;
    }
    if (!prose.trim() || input.length > 2_000 || input.length > remaining) return Promise.resolve(null);
    remaining -= input.length;
    const clip = (async () => {
      const signal = AbortSignal.timeout(timeoutMs);
      await acquire();
      try {
        if (signal.aborted) {
          // Expired in the queue without reaching ElevenLabs: refund it and let a later request retry.
          remaining += input.length;
          clips.delete(id);
          return null;
        }
        return await synthesize(voice, input, id, signal);
      } finally {
        release();
      }
    })().catch(() => null);
    clips.set(id, clip);
    return clip;
  };
}

export type NarrationAudio = ReturnType<typeof createNarrationAudio>;
