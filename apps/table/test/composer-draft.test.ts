import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerDraft } from "../src/hooks/useComposerDraft";

afterEach(() => vi.unstubAllGlobals());

it("clears the sent draft without deleting another tab's newer draft", () => {
  const key = "draft";
  const storage = new Map([[key, "first draft"]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  } });
  const drafts: ReturnType<typeof useComposerDraft>[] = [];
  function Tab() {
    drafts.push(useComposerDraft(key));
    return null;
  }

  renderToStaticMarkup(createElement(Tab));
  storage.set(key, "newer draft");
  renderToStaticMarkup(createElement(Tab));
  drafts[0].clearSent("first draft");
  expect(storage.get(key)).toBe("newer draft");
  drafts[1].clearSent("newer draft");
  expect(storage.has(key)).toBe(false);
});
