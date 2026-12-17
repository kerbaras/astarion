import { useRef, useState } from "react";

export function useComposerDraft(key: string | undefined) {
  const [draft, setDraft] = useState(() => {
    try {
      if (key) return { text: window.localStorage.getItem(key) ?? "", saved: true };
    } catch { /* Storage can be blocked by the browser. */ }
    return { text: "", saved: false };
  });
  const current = useRef(draft);

  function setText(value: string | ((text: string) => string), clearIfStored?: string) {
    const text = typeof value === "string" ? value : value(current.current.text);
    let saved = false;
    try {
      if (key) {
        if (text) window.localStorage.setItem(key, text);
        else if (clearIfStored === undefined || window.localStorage.getItem(key) === clearIfStored) {
          window.localStorage.removeItem(key);
        }
        saved = true;
      }
    } catch { /* Keep the draft in this table if storage is unavailable. */ }
    current.current = { text, saved };
    setDraft(current.current);
  }

  return {
    text: draft.text,
    unsaved: Boolean(draft.text) && !draft.saved,
    setText,
    /** Clears the draft unless the player kept typing after sending `sent`. */
    clearSent: (sent: string) => {
      const text = current.current.text;
      if (text.trim() === sent.trim()) setText("", text);
    },
  };
}
