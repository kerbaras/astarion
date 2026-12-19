export const deliveryCues = ["whispers", "laughs", "sighs", "sarcastic", "curious", "excited", "crying", "mischievously"] as const;
export type DeliveryCue = typeof deliveryCues[number];
export type SpokenSegment = { text: string; npcId?: string; delivery?: DeliveryCue };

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
