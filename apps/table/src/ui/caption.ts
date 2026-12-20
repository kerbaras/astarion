import { useEffect, useMemo, useState } from "react";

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

export type CaptionSource = { id: string; text: string; label?: string; animate: boolean };
export type Caption = { label?: string; spoken: string; pending: string };

/**
 * The line being said now, a page at a time. A new passage lights up word by word
 * at speaking pace and settles on its last page; an old one shows its last page whole.
 * A player's line is never paged.
 */
export function useCaption(source: CaptionSource | null): Caption | null {
  // A player's line shows whole under their name; only Ciro's passages are paged.
  const pages = useMemo(() => (!source ? [] : source.label ? [source.text] : captionPages(source.text)),
    [source?.text, source?.label]);
  const [position, setPosition] = useState<{ id: string; page: number; words: number } | null>(null);
  const id = source?.id;
  const animate = Boolean(source?.animate);

  useEffect(() => {
    if (!id || !animate || pages.length === 0) return;
    const counts = pages.map((page) => page.split(" ").length);
    const spans = counts.map((count) => (count / WORDS_PER_SECOND) * 1000 + PAGE_HOLD_MS);
    const started = performance.now();
    const tick = () => {
      let elapsed = performance.now() - started;
      let page = 0;
      while (page < pages.length - 1 && elapsed > spans[page]) {
        elapsed -= spans[page];
        page += 1;
      }
      const words = Math.min(counts[page], Math.floor((elapsed / 1000) * WORDS_PER_SECOND) + 1);
      setPosition({ id, page, words });
      if (page === pages.length - 1 && words === counts[page]) clearInterval(timer);
    };
    const timer = setInterval(tick, 120);
    tick();
    return () => clearInterval(timer);
  }, [id, animate, pages]);

  if (!source || pages.length === 0) return null;
  const last = pages.length - 1;
  const at = !animate ? { page: last, words: Infinity } : position?.id === source.id ? position : { page: 0, words: 0 };
  const words = pages[at.page].split(" ");
  return {
    label: source.label,
    spoken: words.slice(0, at.words).join(" "),
    pending: words.slice(at.words).join(" "),
  };
}
