export const deliveryCues = ["whispers", "laughs", "sighs", "sarcastic", "curious", "excited", "crying", "mischievously"] as const;
type DeliveryCue = typeof deliveryCues[number];
export type SpokenSegment = { text: string; npcId?: string; delivery?: DeliveryCue };

const narrator = "txi9LWuE8tUdrmjnPriY";
const cast = [
  "LpFgGZKnqzZNQYkCyARb", "5QBvsPE0xvNJervBOXBu", "sRJO39TFBL0JSuZYwaTn",
  "5cAEl5pmt1KzVALYwoXh", "gejACoqUA2q5h7WcVcrt", "eTpsK4oNOlqbgrysCAFj",
  "cZyzRbtZfuASNxoPNGit", "1109HrZokF5kFYLOwVM4", "68F6npFoVK43PWXz9Enh",
  "ZxwBjAVRQs7nFLdaWAy9", "IF7mT3AwLR3Ujpny8Lb3", "qMrN8JqDfmCF34vcwzJ7",
  "z1hfwY8uinQWlOXV5xg3", "yMhqpZJFh8fgHlD9IYOy", "AYsCmpDhPcHnzDaY1aUt",
  "laldjpULk2bQUHATxZoS", "MGGTGrV62sRHdmd7Jywh", "r6LPHDJdODV14IiyK4z4",
  "g7zVL4nBvxHZG9QXy1mM", "S0ZwT9UrXW0aXD1IpCkF",
];

export function castNarration(entries: readonly { speech?: readonly SpokenSegment[]; recipients?: readonly string[] }[]) {
  const voices = new Map<string, string | undefined>();
  for (const { speech, recipients } of entries) {
    if (recipients) continue;
    for (const { npcId } of speech ?? []) {
      if (npcId && !voices.has(npcId)) voices.set(npcId, cast[voices.size]);
    }
  }
  return (npcId?: string) => npcId ? voices.get(npcId) : narrator;
}

export function createNarrationAudio(apiKey: string, fetcher: typeof fetch = fetch, maxCharacters = 25_000) {
  const clips = new Map<string, Promise<Buffer | null>>();
  let remaining = maxCharacters;
  let retained = 0;
  let inFlight = 0;
  return (id: string, voice: string, text: string, { delivery, expressive }: { delivery?: DeliveryCue; expressive?: boolean } = {}) => {
    const cached = clips.get(id);
    if (cached) return cached;
    const cue = delivery && deliveryCues.includes(delivery) ? delivery : undefined;
    const v3 = expressive || cue !== undefined;
    const prose = v3 ? text.replace(/[\[\]]/gu, "") : text;
    const input = cue ? `[${cue}] ${prose}` : prose;
    if (!prose.trim() || input.length > 2_000 || input.length > remaining || inFlight >= 8) return Promise.resolve(null);
    remaining -= input.length;
    inFlight++;
    const clip = (async () => {
      const response = await fetcher(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=mp3_44100_64`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "content-type": "application/json" },
        body: JSON.stringify(v3
          ? { text: input, model_id: "eleven_v3", language_code: "es" }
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
      if (!length || retained + length > 32_000_000) return null;
      retained += length;
      return Buffer.concat(chunks);
    })().catch(() => null).finally(() => { inFlight--; });
    clips.set(id, clip);
    return clip;
  };
}
