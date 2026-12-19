import type { Message, Tool } from "./model.js";

export type ContextTool = {
  tool: Tool;
  execute: (args: unknown) => Promise<object> | object;
};

export type ContextBundle = {
  messages?: readonly Message[];
  systemAddendum?: string;
  tools?: readonly ContextTool[];
  maxToolRounds?: number;
  /** Offers the Brain `narratorCue` in submit_turn_plan; the arm reads it back through `onPlan`. */
  narratorCue?: boolean;
};

export const REDACTED_CANON_PLACEHOLDER = "[omitido]";

/** Recursively scrubs any string failing `isPublicText` so hidden canon never leaks through context tools or payloads. */
export function sanitizePublicValue<T>(value: T, isPublicText: (text: string) => boolean): T {
  if (typeof value === "string") {
    return (isPublicText(value) ? value : REDACTED_CANON_PLACEHOLDER) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePublicValue(item, isPublicText)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizePublicValue(entry, isPublicText);
    }
    return out as T;
  }
  return value;
}
