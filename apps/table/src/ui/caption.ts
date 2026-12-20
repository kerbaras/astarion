import { useEffect, useMemo, useRef, useState } from "react";
import type { FeedEntry } from "../state/table";

type AudioCue = NonNullable<Extract<FeedEntry, { kind: "narration" }>["audio"]>;

/** Two lines is normal and three the most, also on a 360px phone: a page is at most this many characters. */
const PAGE_CHARS = 72;
/** About the pace Ciro speaks at, so the words light up roughly as they are said. */
const WORDS_PER_SECOND = 2.6;
const PAGE_HOLD_MS = 1100;

/** Splits a passage into caption pages at sentence ends, and long sentences at commas or words. */
export function captionPages(text: string, max = PAGE_CHARS): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?…]+(?:[.!?…]+[»”"’)]*|$)/g) ?? [];
  const pages: string[] = [];
  let page = "";
  const push = (piece: string) => {
    if (page && `${page} ${piece}`.length > max) {
      pages.push(page);
      page = piece;
    } else page = page ? `${page} ${piece}` : piece;
  };
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length <= max) push(sentence);
    else for (const piece of splitLong(sentence, max)) push(piece);
  }
  if (page) pages.push(page);
  return pages;
}

function splitLong(sentence: string, max: number) {
  // Even pieces, so a sentence just over a page never leaves one word alone on the next.
  const limit = Math.ceil(sentence.length / Math.ceil(sentence.length / max));
  const pieces: string[] = [];
  let piece = "";
  for (const word of sentence.split(" ")) {
    if (piece && `${piece} ${word}`.length > limit) {
      pieces.push(piece);
      piece = word;
    } else piece = piece ? `${piece} ${word}` : word;
    if (/[,;:]$/.test(word) && piece.length > max * 0.55) {
      pieces.push(piece);
      piece = "";
    }
  }
  if (piece) pieces.push(piece);
  // A short tail that fits on the page before it joins that page instead of standing alone.
  const [previous, last] = pieces.slice(-2);
  if (last && previous && `${previous} ${last}`.length <= max) pieces.splice(-2, 2, `${previous} ${last}`);
  return pieces;
}

/** What saying a word costs in time: its letters, the space after it, and the breath a comma or a sentence end takes. */
function wordWeight(word: string) {
  return word.length + 1 + (/[.!?…][»”"’)]*$/.test(word) ? 8 : /[,;:—][»”"’)]*$/.test(word) ? 4 : 0);
}

/** How many words of the passage the voice has said once it is this far through, 0 to 1. */
export function wordsSpoken(words: readonly string[], share: number) {
  const weights = words.map(wordWeight);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const at = Math.min(1, Math.max(0, share)) * total;
  let start = 0;
  let spoken = 0;
  for (const weight of weights) {
    if (at <= start) break;
    spoken += 1;
    start += weight;
  }
  return spoken;
}

/** The page that holds the last word said, and how many of its words are said. */
function pageAt(counts: readonly number[], spoken: number) {
  let page = 0;
  let before = 0;
  while (page < counts.length - 1 && spoken > before + counts[page]) {
    before += counts[page];
    page += 1;
  }
  return { page, words: Math.min(counts[page], spoken - before) };
}

export type CaptionSource = { id: string; text: string; label?: string; animate: boolean; audio?: AudioCue };
export type Caption = { label?: string; spoken: string; pending: string };
/** How far the voice is through a passage, 0 to 1, or null when the voice will not read it. */
export type Playhead = (cue: AudioCue) => number | null;

/**
 * The line being said now, a page at a time. While Ciro's voice reads a passage the words
 * light up with it; without the voice a new passage lights up at speaking pace. Either way
 * it settles on its last page, and an old one shows its last page whole. A player's line is never paged.
 */
export function useCaption(source: CaptionSource | null, playhead?: Playhead): Caption | null {
  // A player's line shows whole under their name; only Ciro's passages are paged.
  const pages = useMemo(() => (!source ? [] : source.label ? [source.text] : captionPages(source.text)),
    [source?.text, source?.label]);
  const [position, setPosition] = useState<{ id: string; page: number; words: number } | null>(null);
  const id = source?.id;
  const animate = Boolean(source?.animate);
  // A poll may rebuild the entry; the passage's cue only matters by its cursor.
  const audio = useRef(source?.audio);
  audio.current = source?.audio;
  const cursor = source?.audio?.cursor;
  const voiced = cursor !== undefined && Boolean(playhead);

  useEffect(() => {
    if (!id || (!animate && !voiced) || pages.length === 0) return;
    const counts = pages.map((page) => page.split(" ").length);
    const words = pages.join(" ").split(" ");
    const spans = counts.map((count) => (count / WORDS_PER_SECOND) * 1000 + PAGE_HOLD_MS);
    const started = performance.now();
    const paced = () => {
      let elapsed = performance.now() - started;
      let page = 0;
      while (page < pages.length - 1 && elapsed > spans[page]) {
        elapsed -= spans[page];
        page += 1;
      }
      return { page, words: Math.min(counts[page], Math.floor((elapsed / 1000) * WORDS_PER_SECOND) + 1) };
    };
    const tick = () => {
      const share = audio.current && playhead ? playhead(audio.current) : null;
      const at = share !== null ? pageAt(counts, wordsSpoken(words, share))
        : animate ? paced() : { page: pages.length - 1, words: counts[pages.length - 1] };
      setPosition((last) => last?.id === id && last.page === at.page && last.words === at.words ? last : { id, ...at });
      // A voiced passage keeps listening while it is shown whole, since the voice may be switched on to read it.
      if (at.page === pages.length - 1 && at.words === counts[at.page] && (share !== null || !audio.current)) clearInterval(timer);
    };
    const timer = setInterval(tick, 50);
    tick();
    return () => clearInterval(timer);
  }, [id, animate, pages, cursor, playhead]);

  if (!source || pages.length === 0) return null;
  const last = pages.length - 1;
  const at = position?.id === source.id ? position : !animate && !voiced ? { page: last, words: Infinity } : { page: 0, words: 0 };
  const words = pages[at.page].split(" ");
  return {
    label: source.label,
    spoken: words.slice(0, at.words).join(" "),
    pending: words.slice(at.words).join(" "),
  };
}
