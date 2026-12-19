export const deliveryCues = ["whispers", "laughs", "sighs", "sarcastic", "curious", "excited", "crying", "mischievously"] as const;
type DeliveryCue = typeof deliveryCues[number];
export type SpokenSegment = { text: string; npcId?: string; delivery?: DeliveryCue };

/** Performs audio tags on our professional voice clones; eleven_v3 read `[whispers]` lines aloud at full voice. */
const EXPRESSIVE_MODEL_ID = "eleven_v4_turbo";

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

function splitLongText(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];
  const sentences = trimmed.split(/(?<=[.!?…])\s+/u).filter(Boolean);
  const parts: string[] = [];
  let current = "";
  const push = (piece: string) => {
    if (!current) { current = piece; return; }
    if (current.length + 1 + piece.length <= maxChars) { current += ` ${piece}`; return; }
    parts.push(current);
    current = piece;
  };
  for (const sentence of sentences) {
    if (sentence.length <= maxChars) { push(sentence); continue; }
    if (current) { parts.push(current); current = ""; }
    for (const word of sentence.split(/\s+/u)) {
      if (word.length <= maxChars) { push(word); continue; }
      if (current) { parts.push(current); current = ""; }
      for (let i = 0; i < word.length; i += maxChars) parts.push(word.slice(i, i + maxChars));
    }
  }
  if (current) parts.push(current);
  return parts;
}

export function splitSpokenSegments(segments: readonly SpokenSegment[], maxChars = 1_500): SpokenSegment[] {
  const result: SpokenSegment[] = [];
  for (const { text, npcId, delivery } of segments) {
    for (const chunk of splitLongText(text, maxChars)) {
      result.push({ text: chunk, ...(npcId && { npcId }), ...(delivery && { delivery }) });
    }
  }
  return result;
}

export function createNarrationAudio(
  apiKey: string,
  fetcher: typeof fetch = fetch,
  maxCharacters = 100_000,
  maxRetainedBytes = 32_000_000,
) {
  const clips = new Map<string, Promise<Buffer | null>>();
  const retainedSizes = new Map<string, number>();
  let remaining = maxCharacters;
  let retained = 0;
  let inFlight = 0;
  /** Clips are cached by what is spoken, so a clip synthesized ahead of publication serves the published segment. */
  return (voice: string, text: string, { delivery, expressive }: { delivery?: DeliveryCue; expressive?: boolean } = {}) => {
    const cue = delivery && deliveryCues.includes(delivery) ? delivery : undefined;
    const tagged = expressive || cue !== undefined;
    const prose = tagged ? text.replace(/[\[\]]/gu, "") : text;
    const input = cue ? `[${cue}] ${prose}` : prose;
    const id = JSON.stringify([voice, tagged, input]);
    const cached = clips.get(id);
    if (cached) {
      const size = retainedSizes.get(id);
      if (size !== undefined) {
        retainedSizes.delete(id);
        retainedSizes.set(id, size);
      }
      return cached;
    }
    if (!prose.trim() || input.length > 2_000 || input.length > remaining || inFlight >= 8) return Promise.resolve(null);
    remaining -= input.length;
    inFlight++;
    const clip = (async () => {
      const response = await fetcher(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=mp3_44100_64`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "content-type": "application/json" },
        body: JSON.stringify(tagged
          ? { text: input, model_id: EXPRESSIVE_MODEL_ID, language_code: "es" }
          : { text: input, model_id: "eleven_multilingual_v2" }),
        signal: AbortSignal.timeout(12_000),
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
    })().catch(() => null).finally(() => { inFlight--; });
    clips.set(id, clip);
    return clip;
  };
}

export type NarrationAudio = ReturnType<typeof createNarrationAudio>;
