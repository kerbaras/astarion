/** ElevenLabs voices and models land anywhere from -28 to -10 LUFS, so every clip is brought to one level. */
export const NARRATION_TARGET_LUFS = -20;
/** A whispered line stays this far under the rest of the narration instead of being raised to it. */
export const WHISPER_TARGET_LUFS = NARRATION_TARGET_LUFS - 8;
const PEAK_CEILING = 10 ** (-1 / 20);
const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

/** ITU-R BS.1770 K-weighting: a high shelf modelling the head, then the RLB high-pass. */
function kWeighting(sampleRate: number): [Biquad, Biquad] {
  const shelf = Math.tan(Math.PI * 1681.974450955533 / sampleRate);
  const shelfQ = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  const shelfA0 = 1 + shelf / shelfQ + shelf * shelf;
  const pass = Math.tan(Math.PI * 38.13547087602444 / sampleRate);
  const passQ = 0.5003270373238773;
  const passA0 = 1 + pass / passQ + pass * pass;
  return [
    [
      (vh + vb * shelf / shelfQ + shelf * shelf) / shelfA0,
      2 * (shelf * shelf - vh) / shelfA0,
      (vh - vb * shelf / shelfQ + shelf * shelf) / shelfA0,
      2 * (shelf * shelf - 1) / shelfA0,
      (1 - shelf / shelfQ + shelf * shelf) / shelfA0,
    ],
    [1, -2, 1, 2 * (pass * pass - 1) / passA0, (1 - pass / passQ + pass * pass) / passA0],
  ];
}

const lufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare);

/** Gated integrated loudness (BS.1770-4) in LUFS, with 400 ms blocks overlapping by 75%. */
export function integratedLoudness(channels: readonly Float32Array[], sampleRate: number) {
  const length = channels[0]?.length ?? 0;
  if (!length) return -Infinity;
  const [[sb0, sb1, sb2, sa1, sa2], [pb0, pb1, pb2, pa1, pa2]] = kWeighting(sampleRate);
  const hop = Math.round(sampleRate / 10);
  const steps = new Float64Array(Math.max(1, Math.floor(length / hop)));
  for (const samples of channels) {
    let sx1 = 0, sx2 = 0, sy1 = 0, sy2 = 0, py1 = 0, py2 = 0;
    for (let i = 0; i < steps.length * hop && i < length; i++) {
      const x = samples[i];
      const shelved = sb0 * x + sb1 * sx1 + sb2 * sx2 - sa1 * sy1 - sa2 * sy2;
      sx2 = sx1; sx1 = x;
      const weighted = pb0 * shelved + pb1 * sy1 + pb2 * sy2 - pa1 * py1 - pa2 * py2;
      sy2 = sy1; sy1 = shelved;
      py2 = py1; py1 = weighted;
      steps[Math.floor(i / hop)] += weighted * weighted;
    }
  }
  const blocks: number[] = [];
  if (steps.length < 4) blocks.push(steps.reduce((sum, energy) => sum + energy, 0) / Math.min(length, steps.length * hop));
  for (let i = 0; i + 4 <= steps.length; i++) blocks.push((steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]) / (4 * hop));
  const audible = blocks.filter((block) => lufs(block) > ABSOLUTE_GATE_LUFS);
  if (!audible.length) return -Infinity;
  const threshold = lufs(audible.reduce((sum, block) => sum + block, 0) / audible.length) + RELATIVE_GATE_LU;
  const gated = audible.filter((block) => lufs(block) > threshold);
  return lufs(gated.reduce((sum, block) => sum + block, 0) / gated.length);
}

/** Linear gain that brings a clip to its delivery's target loudness without pushing its peak past -1 dBFS. */
export function narrationGain(clip: Pick<AudioBuffer, "numberOfChannels" | "sampleRate" | "getChannelData">, delivery?: string) {
  const channels = Array.from({ length: clip.numberOfChannels }, (_, index) => clip.getChannelData(index));
  const loudness = integratedLoudness(channels, clip.sampleRate);
  if (!Number.isFinite(loudness)) return 1;
  let peak = 0;
  for (const samples of channels) for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  const target = delivery === "whispers" ? WHISPER_TARGET_LUFS : NARRATION_TARGET_LUFS;
  return Math.min(10 ** ((target - loudness) / 20), PEAK_CEILING / peak);
}
