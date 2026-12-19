import { z } from "zod";
import type { DmModel } from "@astarion/sdk/model";
import { withModelRole } from "@astarion/sdk/observability";
import { deliveryCues, splitSpokenSegments } from "./spoken-segments.js";
import type { SpokenSegment } from "./spoken-segments.js";
import { combatPlaceholder, groupSpeechInstructions, IN_FICTION_CORRECTION, peninsularVoice, proseJson, readGroupSpeech, retractsOnAir } from "./prose-gate.js";
import type { ProseReview } from "./prose-gate.js";
import { mentionsTableTerm, tableTermPattern } from "./table-terms.js";

// The contract between the Game Master team and the Narrator: the Brain seals a SceneOutcome from canon,
// and the Narrator may only voice what it carries.

export type CalloutMode = "say" | "ask" | "shout";
export type QuestionStatus = "answered" | "partially_answered" | "unknown" | "social" | "visible";

type Npc = { name: string; archetype: string; voice: string };
export type CommittedAttack = { seq: number; attacker: string; target: string; hit: boolean; damage: number };
export type CombatEquipment = { seq: number; actor: string; target?: string; technique?: string; weapon?: string; items?: string[];
  weaponUse?: "melee" | "ranged" };
export type OutcomeBeat = {
  ref: string;
  kind: "event" | "utterance" | "rejected" | "pending" | "result" | "crossing";
  fact: string;
  numbers: number[];
  npc?: Npc;
  npcId?: string;
  quote?: string;
  crossingQuote?: { trailingPunctuation: string };
  quoteParts?: string[];
  handoffLead?: string;
  playerCallout?: { speaker: string; target?: string; mode?: CalloutMode };
  introduces?: string[];
  revealsInFinding?: string[];
  /** What the NPC asks in return when the line proposes one of their authored offers. */
  price?: string;
  settled?: true;
  disclosures?: string[];
  alternatives?: string[];
  frame?: string;
  /** Public description of the place being entered: the scene's own, else its location's. */
  setting?: string;
  mood?: string;
  requiredText?: string;
  confirmedResult?: string;
  finding?: string;
  featureResult?: { actor: string; feature: string; action: string };
  unansweredBy?: string;
  questions?: { asker: string; text: string }[];
  answeredIntentIds?: string[];
  questionOutcome?: {
    status: QuestionStatus; text: string; speaker?: string; askers?: string[];
  };
  occupiedActors?: string[];
  rejectedAction?: { actor: string; reason: "action_used" | "out_of_reach" | "movement_unavailable"; declaration?: string; target?: string };
  complicationCue?: true;
  notMoved?: string[];
  approach?: { actor: string; target: string; arrived: boolean };
  visibleInspection?: { actor: string; feature: string };
  clueAtCost?: { actor: string; target?: string; cost: string[] };
  steer?: string;
  actions?: Pick<OutcomeBeat, "approach" | "clueAtCost" | "visibleInspection">[];
  committedActions?: { actor: string; declaration: string }[];
  localActions?: { actor: string; declaration: string }[];
  gestureOnly?: true;
  combatOpening?: true;
  frightened?: { target: string; cue: string; cause: string; effect: string };
  identifyByKnowledge?: { actor: string; fact: string };
  failedDistraction?: { actor: string; attempt: string; target: string };
};
export type PrivatePayoff = { text: string; recipients: readonly string[]; fact: string };
/** The sealed, audience-safe result of one turn: the only thing the narrator may render. */
export type SceneOutcome = {
  scene: { name: string; question: string; frame?: string } | null;
  party: string[];
  authoredNames?: string[];
  partyGenders?: Record<string, "masculino" | "femenino" | "neutro">;
  beats: OutcomeBeat[];
  motifs: { id: string; text: string }[];
  recentImagery: string[];
  callbacks: Pick<OutcomeBeat, "ref" | "fact" | "settled">[];
  invitation: { question: string; choices: string[]; addressedTo?: string } | null;
  afterVictory?: true;
  stayPromptKeys?: string[];
  committedAttacks?: CommittedAttack[];
  combatEquipment?: CombatEquipment[];
  visibleCombatDetails?: string[];
  visibleCombatDescriptors?: string[];
};
export interface RepetitionAudit {
  kind: "repeated_scene_frame" | "repeated_npc_line" | "stale_npc_line";
  detail: string;
}

export type Narration = { text: string; motifIds: string[]; fallback: boolean; privatePayoffs?: PrivatePayoff[];
  answeredReplyIds?: string[];
  speech?: SpokenSegment[];
  privateQueries?: { seat: string; text: string }[];
  combatGuidance?: { seat: string; text: string }[];
  clarification?: string;
  clarificationReadings?: string[];
  proseReviews?: ProseReview[];
  /** Every draft failed the prose gate on style alone, so the last faithful one was published anyway. */
  proseGateOverride?: true;
  fallbackReasons?: { stage: "provider" | "parse" | "validator"; reasons?: string[] }[] };
export const dialogueMark = /[«»“”"]|(?:^|\s)—/u;
export const numbersIn = (text: string) => [...text.matchAll(/\d+/gu)].map(([n]) => Number(n));
export const sentence = (text: string) => /[.!?»]$/u.test(text.trim()) ? text.trim() : `${text.trim()}.`;
/** Spanish contracts «a el» and «de el» before a common noun: «junto al mensajero», «la carta del vigía». Quoted speech stays verbatim. */
export const contracted = (text: string) => text.split(/(«[^«»]*»)/u).map((part, i) => i % 2 ? part
  : part.replace(/(?<![\p{L}\p{M}\p{N}])([Aa]|[Dd]e) el(?![\p{L}\p{M}\p{N}])/gu, (_, word: string) => `${word[0]}${word.length === 1 ? "l" : "el"}`))
  .join("");
export const listed = (items: readonly string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} y ${items.at(-1)}` : items[0] ?? "";

const QUESTION_STOPWORDS = new Set([
  "para", "como", "esta", "este", "esto", "algo", "todo", "sobre", "hacia", "desde", "entre", "queda", "quedo", "falta", "pasar", "abrir", "cerrar", "puede", "pueden", "todavia", "ahora",
]);

export function contentWords(value: string): string[] {
  return value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/u)
    .filter((word) => word.length >= 4 && !QUESTION_STOPWORDS.has(word));
}

const replySpeaker = (beat: Pick<OutcomeBeat, "questionOutcome" | "npc" | "playerCallout">) =>
  beat.playerCallout?.speaker ?? beat.questionOutcome?.speaker ?? beat.npc?.name;
export const replyIdentity = (beat: OutcomeBeat) => beat.npcId ?? replySpeaker(beat);
export const playerCalloutLead = ({ speaker, target, mode }: NonNullable<OutcomeBeat["playerCallout"]>) => {
  const verb = mode === "ask" ? "pregunta" : mode === "shout" ? "grita" : "dice";
  return target ? `${speaker} le ${verb} a ${target}` : `${speaker} ${verb}`;
};
export const plainReply = (beat: OutcomeBeat) => Boolean(beat.quote && beat.questionOutcome && replySpeaker(beat)
  && !beat.handoffLead && !beat.introduces?.length && !beat.settled && !beat.price);

function weaveActions(beats: readonly OutcomeBeat[]) {
  const woven: OutcomeBeat[] = [];
  for (let i = 0; i < beats.length;) {
    const first = beats[i++];
    if (first.localActions && !first.confirmedResult && !first.gestureOnly) {
      const deferred: OutcomeBeat[] = [];
      const run = [first];
      let next = i;
      while (next < beats.length) {
        const beat = beats[next];
        if (beat.confirmedResult || beat.gestureOnly) break;
        if (beat.localActions) {
          if (deferred.some(({ introduces }) => introduces?.some((name) =>
            beat.localActions!.some(({ declaration }) => mentionsTableTerm(declaration, name))))) break;
          run.push(beat);
        } else if (!beat.playerCallout && (beat.quote || beat.questionOutcome)) {
          deferred.push(beat);
        } else break;
        next++;
      }
      woven.push({ ...first, localActions: run.flatMap(({ localActions }) => localActions!),
        fact: run.map(({ fact }) => fact).join(" ") }, ...deferred);
      i = next;
      continue;
    }
    const canWeave = (beat: OutcomeBeat) => (beat.approach || beat.clueAtCost || beat.visibleInspection)
      && !beat.requiredText && !beat.confirmedResult && !beat.introduces?.length;
    if (!canWeave(first)) {
      woven.push(first);
      continue;
    }
    const run = [first];
    while (i < beats.length && canWeave(beats[i])) run.push(beats[i++]);
    if (run.length === 1) woven.push(first);
    else woven.push({ ref: first.ref, kind: "event", fact: run.map(({ fact }) => fact).join(" "), numbers: [],
      actions: run.map(({ approach, clueAtCost, visibleInspection }) => ({ approach, clueAtCost, visibleInspection })) });
  }
  return woven;
}

async function composeGroupSpeeches(model: DmModel, beats: readonly OutcomeBeat[], publicText: (text: string) => boolean,
  repair: string | undefined) {
  const result: OutcomeBeat[] = [];
  for (let i = 0; i < beats.length;) {
    const first = beats[i++];
    if (!plainReply(first)) {
      result.push(first);
      continue;
    }
    const group = [first];
    while (i < beats.length && plainReply(beats[i]) && replyIdentity(beats[i]) === replyIdentity(first)) group.push(beats[i++]);
    const questions = [...new Map(group.flatMap((beat) => beat.questions ?? []).flatMap(({ asker, text }) => {
      const interrogatives = text.match(/¿[^¿?]+\?/gu);
      return (interrogatives?.length ? interrogatives : [text]).map((question) => ({ asker, text: question }));
    })
      .map((q) => [JSON.stringify(q), q])).values()];
    if (questions.length < 2 || !questions.every(({ text }) => publicText(text))) {
      result.push(...group);
      continue;
    }
    const identified = questions.map((question, index) => ({ id: `q${index + 1}`, ...question }));
    const speaker = replySpeaker(first);
    const evidence = [...new Set(group.flatMap((beat) => [...(beat.quoteParts ?? [beat.quote!]), ...(beat.disclosures ?? [])]))];
    const reply = await withModelRole("group-speech", () => model.generate(groupSpeechInstructions, [{
      role: "user", text: JSON.stringify({ speaker, voice: group.find((beat) => beat.npc)?.npc?.voice, questions: identified, evidence, repair }),
    }], []));
    let speeches: ReturnType<typeof readGroupSpeech>;
    try {
      speeches = readGroupSpeech(proseJson(reply.text), identified.map(({ id }) => id), publicText);
    } catch (cause) {
      throw new GroupSpeechRejectedError("group speech rejected", { cause });
    }
    for (const [index, speech] of speeches.entries()) {
      const quoteParts = speech.map(({ text }) => text);
      const quote = quoteParts.join(" ");
      const addressed = new Set(speech.flatMap(({ questionIds }) => questionIds));
      const covered = identified.filter(({ id }) => addressed.has(id));
      const fact = `«${quote}»`;
      result.push({ ref: `${first.ref}:speech:${index + 1}`, kind: "utterance", fact, quote, quoteParts, numbers: numbersIn(quote), npcId: first.npcId,
        questions: covered.map(({ asker, text }) => ({ asker, text })),
        questionOutcome: { status: "answered", speaker, text: fact, askers: [...new Set(covered.map(({ asker }) => asker))] } });
    }
  }
  return result;
}

/** A grouped NPC reply came back but failed its check, unlike a provider failure. */
export class GroupSpeechRejectedError extends Error {}

export async function composeNarrationOutcome(model: DmModel, outcome: SceneOutcome, publicText: (text: string) => boolean,
  repair: string | undefined): Promise<SceneOutcome> {
  return { ...outcome, beats: weaveActions(await composeGroupSpeeches(model, outcome.beats, publicText, repair)) };
}

function invitationPrompt(invitation: NonNullable<SceneOutcome["invitation"]>): string {
  return [invitation.addressedTo, invitation.question].filter(Boolean).join(", ");
}

/** Deterministic narration when no valid draft is available. */
export function renderSceneOutcome(outcome: SceneOutcome): string {
  const motif = outcome.motifs[0];
  const invitation = outcome.invitation;
  const prompt = invitation && invitationPrompt(invitation);
  return contracted([
    motif && sentence(motif.text),
    ...outcome.beats.map(({ fact, frame, alternatives, clueAtCost }) => [
      fact, ...(clueAtCost?.cost ?? []), frame, alternatives?.length && `Alternativas: ${alternatives.join("; ")}.`,
    ].filter(Boolean).join(" ")),
    invitation && (invitation.choices.length ? `${prompt} Por ejemplo: ${invitation.choices.join("; ")}.` : prompt),
  ].filter(Boolean).join(" "));
}

/** Deterministic speech segments for fallback narration, keeping narrator and NPC voices distinct. */
export function renderSceneOutcomeSpeech(outcome: SceneOutcome): SpokenSegment[] {
  const speech: SpokenSegment[] = [];
  const narrate = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const last = speech.at(-1);
    if (last && !last.npcId && last.text.length + 1 + trimmed.length <= 1_500) last.text += ` ${trimmed}`;
    else speech.push({ text: trimmed });
  };
  const motif = outcome.motifs[0];
  if (motif) narrate(sentence(motif.text));
  for (const beat of outcome.beats) {
    if (beat.quote && beat.npcId) {
      const quoted = `«${beat.quote}»`;
      const quoteStart = beat.fact.indexOf(quoted);
      const quoteEnd = quoteStart >= 0 ? quoteStart + quoted.length : -1;
      const factLead = quoteStart > 0 ? beat.fact.slice(0, quoteStart).trim() : "";
      if (factLead) narrate(factLead);
      else if (beat.handoffLead) narrate(`${beat.handoffLead} y dice:`);
      else if (replySpeaker(beat)) narrate(`${replySpeaker(beat)}:`);
      const spokenQuote = beat.crossingQuote && !/[.!?]$/u.test(beat.quote)
        ? beat.quote + beat.crossingQuote.trailingPunctuation : beat.quote;
      speech.push({ text: spokenQuote, npcId: beat.npcId });
      const trailing = quoteEnd >= 0 ? beat.fact.slice(quoteEnd).trim() : "";
      if (trailing) narrate(trailing);
      else if (beat.price) narrate(`A cambio: ${sentence(beat.price)}`);
    } else if (beat.fact) {
      narrate(beat.fact);
    }
    for (const cost of beat.clueAtCost?.cost ?? []) narrate(cost);
    if (beat.frame) narrate(beat.frame);
    if (beat.alternatives?.length) narrate(`Alternativas: ${beat.alternatives.join("; ")}.`);
  }
  const invitation = outcome.invitation;
  if (invitation) {
    const prompt = invitationPrompt(invitation);
    narrate(invitation.choices.length ? `${prompt} Por ejemplo: ${invitation.choices.join("; ")}.` : prompt);
  }
  return splitSpokenSegments(speech.map((segment) => segment.npcId ? segment : { ...segment, text: contracted(segment.text) }));
}

export function renderedOutcomeKeys(outcome: SceneOutcome): string[] {
  return [...outcome.motifs.slice(0, 1).map(({ id }) => id), ...(outcome.stayPromptKeys ?? [])];
}

export const maxNarrationLine = 600;
export const maxDialogueLead = 90;
const line = z.string().trim().min(1).max(maxNarrationLine);
const delivery = z.enum(deliveryCues).optional();
const segment = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("narration"), text: line, delivery }),
  z.strictObject({ kind: z.literal("reply"), replyId: z.string(), lead: z.string().trim().min(1).max(maxDialogueLead).optional(), delivery }),
]);
export const narrationSchema = z.strictObject({
  ambience: z.strictObject({ motifId: z.string(), text: line }).nullable(),
  segments: z.array(segment),
  callback: z.strictObject({ ref: z.string(), text: line }).nullable(),
  invitation: line.nullable(),
});
type NarrationDraft = z.infer<typeof narrationSchema>;
const narrationFields = new Set(["ambience", "motifId", "text", "segments", "kind", "replyId", "lead", "delivery", "ref", "callback", "invitation"]);
const schemaProblems = (issues: z.ZodError["issues"]) => issues.map(({ path, code }) => {
  const field = path.map((part) => typeof part === "number" || narrationFields.has(String(part)) ? part : "?").join(".");
  return `${field || "draft"} (${code})`;
});

export const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const ARRIVAL_VERB = "(?:llega(?:n|ron|r)?|lleg[oó]|vuelve(?:n)?|volvi[oó]|volvieron|volver|regresa(?:n|ron|r)?|regres[oó]|entra(?:n|ron|r)?|entr[oó]|cruza(?:n|ron|r)?|cruz[oó]|avanza(?:n|ron|r)?|avanz[oó]|baja(?:n|ron|r)?|baj[oó]|sube(?:n)?|subi[oó]|subieron|subir|irrumpe(?:n)?|irrumpi[oó]|irrumpieron|irrumpir|se\\s+(?:acerca|acercan|adentra|adentran|dirige|dirigen))";
const GROUP_ARRIVAL = new RegExp(`\\b(?:el\\s+grupo|todos|todas)\\b(?:\\s+(?:entero|completo))?\\s+${ARRIVAL_VERB}\\b`, "iu");
const CLAUSE_SPLIT = /[.!?;\n]+|\b(?:cuando|donde|mientras|pero|aunque|porque)\b/iu;

function creditsUnmovedHero(text: string, name: string): boolean {
  const nameRe = `(?<![\\p{L}\\p{N}])${escapeRegex(name)}(?![\\p{L}\\p{N}])`;
  const subjectMoves = new RegExp(
    `${nameRe}(?:(?:,\\s*|\\s+[ye]\\s+)[\\p{L}\\p{N}]+){0,3}\\s+(?:(?:tambi[eé]n|junto\\s+a\\s+[\\p{L}\\p{N}]+|de\\s+nuevo|otra\\s+vez|ya|todav[ií]a|a[uú]n)\\s+)*${ARRIVAL_VERB}\\b`,
    "iu",
  );
  const accompaniedMoves = new RegExp(
    `\\b${ARRIVAL_VERB}\\b(?:(?![.!?;,:]|\\b(?:y|e|ni|se|encuentra[ns]?|topa[ns]?|habla[ns]?|halla[ns]?|choca[ns]?|queda[ns]?|sigue[ns]?)\\b).)*(?:,\\s*|\\s+)\\b(?:con|junto\\s+a|acompañad[oa]s?\\s+(?:de|por))\\s+(?:[\\p{L}\\p{N}]+(?:,\\s*|\\s+[ye]\\s+)){0,3}${nameRe}`,
    "iu",
  );
  const carriedMoves = new RegExp(
    `\\b${ARRIVAL_VERB}\\b[^.!?;]*\\b(?:cargando|llevando|arrastrando|trayendo)(?:\\s+(?:en\\s+brazos|a\\s+cuestas|consigo))?\\s+(?:a|con)\\s+(?:[\\p{L}\\p{N}]+(?:,\\s*|\\s+[ye]\\s+)){0,3}${nameRe}`,
    "iu",
  );
  const seenReturning = new RegExp(
    `\\b(?:ve|ven|mira|miran|observa|observan)\\s+(?:llegar|volver|regresar|entrar|cruzar|avanzar|bajar|subir)\\s+a\\s+(?:[\\p{L}\\p{N}]+(?:,\\s*|\\s+[ye]\\s+)){0,3}${nameRe}`,
    "iu",
  );
  return text.split(CLAUSE_SPLIT).some((clause) =>
    subjectMoves.test(clause) || accompaniedMoves.test(clause) || carriedMoves.test(clause) || seenReturning.test(clause));
}

/** Outcome check: coverage, order, supported numbers, dialogue only from canon, offered motifs/callbacks, visibility. */
export function checkNarration(outcome: SceneOutcome, raw: unknown, withheld: readonly string[] = [], hidden: readonly string[] = [],
  privateNpcTerms: readonly string[] = []): string[] {
  const parsed = narrationSchema.safeParse(raw);
  if (!parsed.success) return [`Formato inválido: ${schemaProblems(parsed.error.issues).join("; ")}`];
  const draft = parsed.data;
  const problems: string[] = [];
  const expected = outcome.beats.flatMap(({ ref, quote }) => quote === undefined ? [] : [ref]);
  const got = draft.segments.flatMap((part) => part.kind === "reply" ? [part.replyId] : []);
  const missing = expected.filter((ref) => !got.includes(ref));
  const unknown = got.filter((ref) => !expected.includes(ref));
  if (missing.length) problems.push(`Faltan réplicas: ${missing.join(", ")}`);
  if (unknown.length) problems.push(`Referencias desconocidas: ${unknown.join(", ")}`);
  if (new Set(got).size !== got.length) problems.push("Cada resultado se cuenta una sola vez");
  if (!missing.length && !unknown.length && got.join() !== expected.join()) problems.push(`El orden debe ser ${expected.join(", ")}`);
  if (draft.segments.length !== outcome.beats.length) problems.push("Faltan o sobran segmentos: incluí uno por cada resultado.");
  const unsupported = (text: string, allowed: readonly number[]) => numbersIn(text).filter((n) => !allowed.includes(n));
  const checkSettledText = ({ ref, fact, settled }: SceneOutcome["callbacks"][number], text: string) => {
    if (settled && text !== fact) problems.push(`${ref}: copiá el fact del trato sellado literalmente, sin volver a ofrecerlo ni cambiar sus términos`);
  };
  const introduced = new Set<string>();
  const pendingNames = [...new Set(outcome.beats.flatMap(({ introduces, revealsInFinding }) => [...introduces ?? [], ...revealsInFinding ?? []]))];
  const checkNameOrder = (text: string | undefined | null) => {
    if (text && pendingNames.some((term) => !introduced.has(term)
      && !outcome.party.includes(term) && mentionsTableTerm(text, term))) {
      problems.push("No uses el nombre de un PNJ antes de que se revele en la escena.");
    }
  };
  checkNameOrder(draft.ambience?.text);
  const draftTexts: { text: string; beat: OutcomeBeat; lead?: true }[] = [];
  let previousSpeaker: string | undefined;
  let repliesInRun = 0;
  for (const [index, part] of draft.segments.entries()) {
    const beat = outcome.beats[index];
    if (!beat) continue;
    const { ref } = beat;
    if (beat.quote !== undefined) {
      const speaker = replySpeaker(beat);
      repliesInRun = speaker && speaker === previousSpeaker ? repliesInRun + 1 : 1;
      previousSpeaker = speaker;
      if (part.kind !== "reply" || part.replyId !== ref) {
        problems.push(`${ref}: incluí la réplica sellada en este lugar.`);
      } else {
        if (!beat.handoffLead && !beat.playerCallout && !beat.crossingQuote && repliesInRun !== 2 && !part.lead) {
          problems.push(`${ref}: falta un enlace antes de la réplica.`);
        }
        // A led reply restarts the run: the same NPC's next reply may follow it without a lead of its own.
        if (part.lead) repliesInRun = 1;
        if (beat.handoffLead && part.lead) problems.push(`${ref}: la entrega ya trae su enlace; no agregues lead.`);
        if (beat.crossingQuote && part.lead) problems.push(`${ref}: el cruce ya trae su contexto; no agregues lead.`);
        if (part.lead && !beat.playerCallout) {
          checkNameOrder(part.lead);
          draftTexts.push({ text: part.lead, beat, lead: true });
          if (numbersIn(part.lead).length) problems.push(`${ref}: sin cifras en el enlace de diálogo.`);
        }
        for (const term of beat.introduces ?? []) introduced.add(term);
      }
      continue;
    }
    previousSpeaker = undefined;
    repliesInRun = 0;
    if (part.kind !== "narration") {
      problems.push(`${ref}: falta el resultado narrado.`);
      continue;
    }
    const { text } = part;
    draftTexts.push({ text, beat });
    const disclosure = beat.revealsInFinding?.length ? beat.requiredText : undefined;
    const reveal = disclosure ? text.indexOf(disclosure) : -1;
    checkNameOrder(reveal === -1 ? text : text.slice(0, reveal));
    if (reveal !== -1) {
      for (const term of beat.introduces ?? beat.revealsInFinding ?? []) introduced.add(term);
      checkNameOrder(text.slice(reveal + disclosure!.length));
    }
    const invented = unsupported(text, beat.numbers);
    if (invented.length) problems.push(`${ref}: números no confirmados (${invented.join(", ")})`);
    if (beat.requiredText && !text.toLowerCase().includes(beat.requiredText.toLowerCase())) {
      problems.push(`${ref}: falta el resultado confirmado: ${beat.requiredText}`);
    }
    if (beat.confirmedResult && text.toLowerCase() !== beat.confirmedResult.toLowerCase()) {
      problems.push(`${ref}: falta el resultado confirmado: ${beat.confirmedResult}`);
    }
    if (beat.steer && !mentionsLead(text, beat.steer)) {
      problems.push(`${ref}: el cambio en la ficción tiene que volver a atraer la atención hacia ${beat.steer}`);
    }
    if (beat.questionOutcome && text !== beat.questionOutcome.text) {
      problems.push(`${ref}: conservá el resultado de la pregunta.`);
    }
    if (beat.featureResult) {
      const { actor, feature, action } = beat.featureResult;
      const words = contentWords(feature + " " + action).map(stem);
      const onlyAttempted = /\b(?:intenta(?:n|ron)?|intentó|trata(?:n|ron)? de|trató de|no (?:logra|consigue|puede)n?|sin (?:lograr|conseguir))\b/iu.test(text);
      const unchanged = /\b(?:sigue[n]? (?:cerrad[oa]s?|apagad[oa]s?|igual(?:es)?|sin cambios)|no (?:cede[n]?|se mueve[n]?)|nada cambia)\b/iu.test(text);
      if (onlyAttempted || unchanged || !mentionsPhrase(text, actor)
        || (words.length && !contentWords(text).map(stem).some((word) => words.includes(word)))) {
        problems.push(`${ref}: falta el resultado confirmado: ${actor} completa «${action}» en ${feature}; contalo con tus palabras`);
      }
    }
    if (beat.unansweredBy && !mentionsPhrase(text, beat.unansweredBy.split(",")[0])) {
      problems.push(`${ref}: nombrá a ${beat.unansweredBy}, que deja la pregunta sin respuesta`);
    }
    if (beat.occupiedActors && (beat.occupiedActors.some((name) => !mentionsPhrase(text, name))
      || !/\b(?:no|sin|ni|tampoco)\b/iu.test(text))) {
      problems.push(`${ref}: nombrá a ${listed(beat.occupiedActors)} y dejá claro que no llega a hacer lo segundo`);
    }
    checkSettledText(beat, text);
    if (beat.rejectedAction?.reason === "action_used" && /\bdejan? sin \p{L}+(?:ar|er|ir)\b/iu.test(text)
      && !/\bdejan? sin \p{L}+(?:ar|er|ir)\b/iu.test(beat.fact)) {
      problems.push(`${ref}: contá qué no llega a hacer ${beat.rejectedAction.actor} («no llega a…»), no con «deja sin…»`);
    }
    if (peninsularVoice.test(text) && !peninsularVoice.test(beat.fact)) {
      problems.push(`${ref}: la mesa habla en rioplatense: vos y ustedes, nunca vosotros («dejad», «tenéis», «os»)`);
    }
    if (beat.kind === "rejected" && /\bel cuerpo\b[^.!?]{0,25}\bno (?:le )?responde\b/iu.test(text)
      && !/\bel cuerpo\b[^.!?]{0,25}\bno (?:le )?responde\b/iu.test(beat.fact)) {
      problems.push(`${ref}: no describas parálisis ni «el cuerpo no responde» para un rechazo de turno o acción`);
    }
  }
  const sealedText = outcome.beats.flatMap(({ quote, quoteParts }) => quoteParts ?? (quote ? [quote] : []));
  for (const { text, beat } of draftTexts) {
    const copiedCrossing = beat.kind === "crossing" && text.toLowerCase() === beat.confirmedResult?.toLowerCase();
    if (!copiedCrossing && (dialogueMark.test(text) || sealedText.some((quote) => mentionsPhrase(text, quote)))) {
      problems.push(`${beat.ref}: no escribas diálogo ni copies réplicas selladas.`);
    }
  }
  checkNameOrder(draft.callback?.text);
  checkNameOrder(draft.invitation);
  if (draft.ambience && !outcome.motifs.some(({ id }) => id === draft.ambience!.motifId)) problems.push(`Motivo no ofrecido: ${draft.ambience.motifId}`);
  const callback = draft.callback && outcome.callbacks.find(({ ref }) => ref === draft.callback!.ref);
  if (draft.callback) {
    if (callback) checkSettledText(callback, draft.callback.text);
    else problems.push(`Callback no ofrecido: ${draft.callback.ref}`);
  }
  if (draft.invitation && !outcome.invitation) problems.push("No invites a actuar: no hay decisión abierta");
  const addressedTo = outcome.invitation?.addressedTo;
  if (outcome.afterVictory && outcome.invitation && draft.invitation !== outcome.invitation.question) {
    problems.push("Cerrá con la pregunta del outcome para todo el grupo.");
  }
  const addressedNames = addressedTo
    ? addressedTo.split(/,\s*|\s+[ye]\s+/u).map((part) => part.trim()).filter(Boolean)
    : [];
  if (addressedTo && (!draft.invitation || !addressedNames.every((name) => mentionsPhrase(draft.invitation!, name)))) {
    problems.push(`Dirigí la invitación a ${addressedTo} por su nombre`);
  } else if (addressedNames.length > 1 && draft.invitation && /^\s*[\p{L}\p{N}]+,\s*¿?\s*(?:vos|tú)\b/iu.test(draft.invitation)) {
    problems.push(`Dirigí la invitación a ${addressedTo} en conjunto, sin pedirle a una persona que responda por otra`);
  }
  for (const [label, text] of [["ambience", draft.ambience?.text], ["callback", draft.callback?.text], ["invitation", draft.invitation]] as const) {
    const prose = label === "invitation" && addressedNames.length
      ? addressedNames.reduce((acc, name) => acc.replace(name.toLowerCase(), ""), text?.toLowerCase() ?? "") : text;
    if (prose && !(label === "callback" && callback?.settled) && numbersIn(prose).length) problems.push(`${label}: sin cifras fuera de los resultados`);
    if (text && label !== "callback" && dialogueMark.test(text)) problems.push(`${label}: diálogo que no figura en el outcome`);
  }
  const allTexts = [draft.ambience?.text, ...draftTexts.map(({ text }) => text), draft.callback?.text, draft.invitation].filter((t): t is string => Boolean(t));
  if ([draft.ambience?.text, ...draft.segments.map((part, index) =>
    part.kind === "reply" ? part.lead : outcome.beats[index]?.kind === "crossing" ? undefined : part.text),
    callback?.settled ? undefined : draft.callback?.text, draft.invitation].some((text) => text && /\[[^\]\r\n]+\]/u.test(text))) {
    problems.push("No escribas marcas entre corchetes en el texto; usá solo el campo delivery para la voz.");
  }
  for (const text of allTexts) {
    if (/\bdesde donde est[aá]s\b/iu.test(text)) {
      problems.push("Narrá la perspectiva de la mesa o nombrá al personaje que observa.");
    }
    if (/\bla informaci[oó]n disponible\b|\bya sabe lo que buscaba\b|\bcontra (?:CD|defensa)\b|\bmaniobra realizada\b|\b\d+\s*XP\b|\busa Atacar\b|\bqueda fuera de combate\b|\bel combate termina[^.!?]*\bvictoria\b|\b\d+\s+de\s+\d+\s+segmentos\b|\bgana(?:n)? Inspiraci[oó]n\b/iu.test(text)) {
      problems.push("Evitá la voz de sistema: contá lo que ven, oyen o dicen en la escena.");
    }
    if (/(?:^|\n)\s*(?:[-*•]\s|\d+[.)]\s)/u.test(text)) problems.push("No presentes respuestas en una lista.");
    if (retractsOnAir(text)) problems.push(IN_FICTION_CORRECTION);
    if (/\bno te puedo confirmar\b/iu.test(text)) problems.push("Nombrá en voz del PNJ qué dice la fuente y qué dato concreto no aclara.");
    if (/\bya est[aá] acordado\b/iu.test(text)) problems.push("Evitá la muletilla «Ya está acordado»");
    if (/\bla (?:escena|atenci[oó]n) se vuelve hacia\b/iu.test(text)) problems.push("Evitá la muletilla mecánica «La atención/escena se vuelve hacia…»");
  }
  const notMoved = [...new Set(outcome.beats.flatMap((beat) => beat.notMoved ?? []))];
  if (notMoved.length && allTexts.some((text) => GROUP_ARRIVAL.test(text))) {
    problems.push(`No uses «el grupo» ni «todos» al llegar cuando ${listed(notMoved)} ${notMoved.length > 1 ? "no se movieron" : "no se movió"}`);
  }
  for (const name of notMoved) {
    if (allTexts.some((text) => creditsUnmovedHero(text, name))) {
      problems.push(`${name} no se movió en esta escena: no lo acredites al llegar o viajar`);
    }
  }
  if (outcome.partyGenders) {
    const feminine = Object.entries(outcome.partyGenders).filter(([, g]) => g === "femenino").map(([name]) => name);
    const masculine = Object.entries(outcome.partyGenders).filter(([, g]) => g === "masculino").map(([name]) => name);
    const mascAdj = /(?:,\s*|\b(?:queda|quede|est[aá]|est[eé]|cae|caiga|sigue|siga|parece|sale|vuelve)\s+(?:[^.!?]{0,20}\s+)?)\b(listo|enredado|derribado|aturdido|herido|ca[ií]do|preparado|atrapado)\b/iu;
    for (const text of allTexts) {
      for (const part of text.split(/[.!?]+/u)) {
        for (const name of feminine) {
          if (!part.includes(name) || masculine.some((other) => part.includes(other))) continue;
          const bad = mascAdj.exec(part);
          if (bad) problems.push(`Concordancia de género: ${name} es femenino, no uses «${bad[1]}»`);
        }
      }
    }
  }
  const mentioned = new Set<string>();
  let mentionsPrivateNpcTerm = false;
  const privateNpcPatterns = privateNpcTerms.map((term) => tableTermPattern([term]));
  if (withheld.length || hidden.length || privateNpcTerms.length) {
    const checkTerms = (text: string | undefined | null, fact = "", requiredText?: string) => {
      if (!text) return;
      if (withheld.length || hidden.length) {
        const heroes = outcome.party.filter((name) => mentionsTableTerm(fact, name));
        const allowed = new Set(heroes.map((name) => name.toLowerCase()));
        for (const [term] of text.matchAll(tableTermPattern([...withheld, ...hidden, ...heroes]))) {
          if (!allowed.has(term.toLowerCase())) mentioned.add(term.toLowerCase());
        }
      }
      if (!mentionsPrivateNpcTerm && privateNpcTerms.length) {
        const required = requiredText && tableTermPattern([requiredText]).exec(text);
        mentionsPrivateNpcTerm = privateNpcPatterns.some((pattern) =>
          [...text.matchAll(pattern)].some(({ 0: term, index }) =>
            !required || index < required.index || index + term.length > required.index + required[0].length));
      }
    };
    checkTerms(draft.ambience?.text);
    for (const { text, beat, lead } of draftTexts) {
      checkTerms(text, beat.fact, lead ? undefined : beat.requiredText);
    }
    checkTerms(draft.callback?.text, callback ? callback.fact : undefined);
    checkTerms(draft.invitation, [outcome.invitation?.addressedTo, outcome.invitation?.question].filter(Boolean).join(" "));
  }
  for (const name of withheld) if (mentioned.has(name.toLowerCase())) problems.push(`Menciona a alguien que la mesa no conoce: ${name}`);
  if (mentionsPrivateNpcTerm || hidden.some((term) => mentioned.has(term.toLowerCase()))) {
    problems.push("No menciones detalles que el grupo todavía no descubrió");
  }
  return problems;
}

function narrationPayload({ committedAttacks: _committedAttacks, ...outcome }: SceneOutcome) {
  return { ...outcome, beats: outcome.beats.map(({ fact, npcId: _npcId, answeredIntentIds: _answeredIntentIds, ...beat }) => beat.quote === undefined
    ? beat.approach || beat.clueAtCost || beat.visibleInspection || beat.actions || beat.localActions
      || beat.frightened || beat.identifyByKnowledge || beat.failedDistraction || beat.rejectedAction ? beat : { fact, ...beat } : {
    replyId: beat.ref, speaker: replySpeaker(beat), voice: beat.npc?.voice, quote: beat.quote,
    addressees: beat.playerCallout ? [beat.playerCallout.target ?? "el grupo"] : beat.questionOutcome?.askers ?? beat.questions?.map(({ asker }) => asker),
    ...(beat.playerCallout && { playerCallout: true }),
    ...(beat.crossingQuote && { crossingQuote: true }),
    introduces: beat.introduces, questions: beat.questions, price: beat.price, settled: beat.settled, handoffLead: beat.handoffLead,
  }) };
}

export function combatNarrationInput<T>(input: T, descriptor: string): T {
  return JSON.parse(JSON.stringify(input), (key, value: unknown) => typeof value === "string" && key !== "quote"
    ? value.replace(combatPlaceholder, (match) => match.startsWith("L") ? `L${descriptor.slice(1)}` : descriptor)
    : value) as T;
}

export function combatDescriptors(cues: readonly string[]) {
  const details = cues.join(" ");
  return [
    ...(/\balas\b/iu.test(details) ? ["la criatura alada"] : []),
    ...(/\bcola espinosa\b/iu.test(details) ? ["la criatura de cola espinosa"] : []),
  ];
}

export function combatNarrationOutcome(outcome: SceneOutcome): SceneOutcome {
  if (JSON.stringify(outcome).search(combatPlaceholder) === -1) return outcome;
  const descriptors = combatDescriptors(outcome.visibleCombatDetails ?? []);
  return combatNarrationInput({ ...outcome, ...(descriptors.length && { visibleCombatDescriptors: descriptors }) },
    descriptors[0] ?? "la criatura");
}

export function proseGateEvidence(outcome: SceneOutcome) {
  const filtered = combatNarrationOutcome({ ...outcome, beats: outcome.beats.filter(({ combatOpening }) => !combatOpening) });
  return {
    facts: narrationPayload(filtered),
    authoredNames: [...new Set([...(filtered.authoredNames ?? filtered.party),
      ...filtered.beats.flatMap(({ introduces }) => introduces ?? [])])],
    sealedReplies: filtered.beats.flatMap((beat) => beat.quote === undefined ? [] :
      [{ replyId: beat.ref, speaker: replySpeaker(beat), text: beat.quote, ...(beat.crossingQuote && { renderedText: beat.fact }) }]),
    committedAttacks: filtered.committedAttacks ?? [],
  };
}

export function assembleNarration({ ambience, segments, callback, invitation }: NarrationDraft, outcome: SceneOutcome) {
  const prose: string[] = [];
  const speech: SpokenSegment[] = [];
  const narrate = (told: string, delivery?: SpokenSegment["delivery"]) => {
    const text = contracted(told);
    prose.push(text);
    const last = speech.at(-1);
    if (!delivery && last && !last.delivery && !last.npcId && last.text.length + text.length < 1_500) last.text += ` ${text}`;
    else speech.push({ text, ...(delivery && { delivery }) });
  };
  if (ambience) narrate(sentence(ambience.text));
  for (const [i, part] of segments.entries()) {
    const beat = outcome.beats[i];
    if (part.kind === "narration") {
      narrate(beat.kind === "crossing" ? beat.fact : sentence(part.text), part.delivery);
      continue;
    }
    if (beat.handoffLead) narrate(`${beat.handoffLead} y dice:`);
    else if (beat.playerCallout) narrate(`${playerCalloutLead(beat.playerCallout)}:`);
    else if (part.lead) narrate(/[:;]$/u.test(part.lead) ? part.lead : sentence(part.lead));
    prose.push(beat.crossingQuote ? beat.fact : `«${beat.quote}»`);
    const quote = beat.quote!;
    const spokenQuote = beat.crossingQuote && !/[.!?]$/u.test(quote) ? quote + beat.crossingQuote.trailingPunctuation : quote;
    speech.push({ text: spokenQuote, ...(beat.npcId && { npcId: beat.npcId }), ...(part.delivery && { delivery: part.delivery }) });
    if (beat.price) narrate(`A cambio: ${sentence(beat.price)}`);
  }
  if (callback) narrate(sentence(callback.text));
  if (outcome.stayPromptKeys?.length && outcome.invitation) narrate(sentence(invitationPrompt(outcome.invitation)));
  else if (invitation) narrate(sentence(invitation));
  return { text: prose.join(" "), speech: splitSpokenSegments(speech) };
}

export function mentionsPhrase(text: string, phrase: string): boolean {
  const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const expected = words(phrase);
  return Boolean(expected && ` ${words(text)} `.includes(` ${expected} `));
}

/** A lead is told when the text names its head word and at least half (rounded up) of its other content words, in any wording. */
function mentionsLead(text: string, lead: string): boolean {
  if (mentionsTableTerm(text, lead)) return true;
  const [head, ...rest] = contentWords(lead).map(stem);
  if (!head) return false;
  const told = new Set(contentWords(text).map(stem));
  return told.has(head) && rest.filter((word) => told.has(word)).length >= Math.ceil(rest.length / 2);
}

function stem(word: string): string {
  return word.length >= 6 ? word.slice(0, 5) : word;
}