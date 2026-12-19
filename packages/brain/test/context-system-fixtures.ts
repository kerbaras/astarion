import type { SceneOutcome } from "../src/scene-outcome.js";

export function goodDraft(outcome: SceneOutcome) {
  return {
    segments: outcome.beats.map((beat) => beat.quote === undefined
      ? { kind: "narration" as const, text: beat.confirmedResult ?? beat.requiredText ?? beat.fact }
      : { kind: "reply" as const, replyId: beat.ref, ...(beat.handoffLead || beat.playerCallout || beat.crossingQuote ? {} : { lead: "Responde:" }) }),
    ambience: null,
    callback: null,
    invitation: outcome.invitation?.question ?? null,
  };
}
