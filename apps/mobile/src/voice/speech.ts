/** Shorter holds are a tap on the mic, not an action. */
export const MIN_CLIP_MS = 400;
/** Speech peaks well above this on the recorder's meter; room noise and breath stay under it. */
export const SPEECH_DB = -40;
export const MIN_VOICED_MS = 180;

/**
 * Whether a held clip carries speech worth transcribing. Without metering (a recorder that does not report it)
 * only the length of the hold counts.
 */
export function heardSpeech(clip: { heldMs: number; metered: boolean; voicedMs: number }) {
  return clip.heldMs >= MIN_CLIP_MS && (!clip.metered || clip.voicedMs >= MIN_VOICED_MS);
}
