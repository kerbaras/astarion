import { readFileSync } from "node:fs";
import type { Projection } from "@astarion/engine";
import {
  ARMORS, CONSUMABLES, createMonster, DIFFICULTIES, JOB_SKILLS, MONSTER_RANKS, SKILL_LABELS, WEAPONS,
} from "@astarion/engine/rulesets/d20";
import type { DiceSpec } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";

export type RuleEntryKind = "rule" | "spell" | "item" | "creature" | "check";

/** One citable piece of the manual the Rulekeeper consults: a rule, a job skill, an item, a stat block or a scene check. */
export type RuleEntry = { id: string; kind: RuleEntryKind; title: string; text: string; source: string };

const RULES_DOC = new URL("../../../../docs/v2/rules.md", import.meta.url);
export const RULES_SOURCE = "docs/v2/rules.md";

const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*?/g, "").trim();
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const dice = ({ count, sides }: DiceSpec) => `${count}d${sides}`;
const signed = (value: number) => (value < 0 ? `${value}` : `+${value}`);

/** Splits the rules spec into one entry per bullet, paragraph or table row, keyed by its section. */
export function parseRulesManual(markdown: string): RuleEntry[] {
  const entries: RuleEntry[] = [];
  let section: string | undefined;
  let header: string[] | undefined;
  let count = 0;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      section = plain(heading[1]);
      header = undefined;
      count = 0;
      continue;
    }
    const content = line.trim();
    if (!section || !content || /^balance targets/i.test(section)) continue;
    const add = (title: string, text: string) => entries.push({
      id: `rules.${slug(section!)}.${++count}`, kind: "rule", title, text, source: `${RULES_SOURCE}#${slug(section!)}`,
    });
    if (content.startsWith("|")) {
      const cells = content.split("|").slice(1, -1).map((cell) => plain(cell));
      if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
      if (!header) {
        header = cells;
        continue;
      }
      add(`${section}: ${cells[0]}`, cells.map((cell, i) => `${header![i]}: ${cell}`).join("; "));
      continue;
    }
    header = undefined;
    const text = plain(content.replace(/^-\s+/, ""));
    add(/^([^:]{1,60}):/.exec(text)?.[1] ?? section, text);
  }
  return entries;
}

/** Job skills, weapons, armor, consumables and rank stat blocks exactly as the engine computes them. */
export function engineRuleEntries(): RuleEntry[] {
  const source = "engine:d20";
  return [
    ...Object.values(JOB_SKILLS).map(({ id, name, job, tier, mpCost, summary }): RuleEntry => ({
      id: `spell.${id}`, kind: "spell", title: name, source,
      text: `${name} (habilidad de ${job}, nivel ${tier}, ${mpCost} PM): ${summary}`,
    })),
    ...Object.values(WEAPONS).map(({ id, name, damage, stats, maxRange, twoHanded }): RuleEntry => ({
      id: `item.${id}`, kind: "item", title: name, source,
      text: `${name}: daño ${dice(damage)} + ${stats.join(" o ")}; alcance máximo ${maxRange}; ${twoHanded ? "a dos manos" : "a una mano"}.`,
    })),
    ...Object.values(ARMORS).map(({ id, name, defBonus, stealthDisadvantage }): RuleEntry => ({
      id: `item.${id}`, kind: "item", title: name, source,
      text: `${name}: +${defBonus} DEF${stealthDisadvantage ? "; Desventaja en Sigilo" : ""}.`,
    })),
    ...Object.values(CONSUMABLES).map(({ id, name, resource, dice: roll, bonus }): RuleEntry => ({
      id: `item.${id}`, kind: "item", title: name, source,
      text: `${name}: recupera ${dice(roll)} + ${bonus} ${resource === "hp" ? "PV" : "PM"}; beberla cuesta la acción.`,
    })),
    ...Object.values(MONSTER_RANKS).map((rank): RuleEntry => ({
      id: `creature.rank_${rank.rank}`, kind: "creature", title: `Monstruo de rango ${rank.rank}`, source,
      text: `Monstruo de rango ${rank.rank}: ${rank.hp} PV, DEF ${rank.def}, ataque ${signed(rank.attackBonus)}, daño ${dice(rank.damageDice)} + ${rank.damageBonus}, ${rank.actionsPerRound} acción(es) por ronda, ${rank.xp} XP.`,
    })),
  ];
}

/** The kit's creatures (boss stat blocks as combat builds them) and the items its NPCs hold. */
export function kitRuleEntries(state: Projection): RuleEntry[] {
  if (state.run.campaignPackage === undefined) return [];
  const campaign = parseAdventurePackage(state.run.campaignPackage);
  if (campaign.schemaVersion !== 2) return [];
  const names = new Map(campaign.kit.npcs.map(({ id, name }) => [id, name]));
  const source = `kit:${campaign.id}`;
  return [
    ...campaign.kit.bosses.map(({ id, npcId, stats, tactics }): RuleEntry => {
      const { rank = "E", hp: maxHp, ...rest } = stats ?? {};
      const name = names.get(npcId) ?? npcId;
      const monster = createMonster(rank, { ...rest, maxHp, id: npcId, name, isBoss: true, zone: "cuerpo_a_cuerpo" });
      return {
        id: `creature.${id}`, kind: "creature", title: name, source,
        text: [
          `${name} (jefe de rango ${monster.rank}): ${monster.maxHp} PV, DEF ${monster.def}, ataque ${signed(monster.attackBonus)}, daño ${dice(monster.damageDice)} + ${monster.damageBonus}, ${monster.actionsPerRound} acciones por ronda, ${monster.xp} XP.`,
          ...monster.traits.map((trait) => `Rasgo: ${trait}.`),
          ...(monster.telegraphedSpecial ? [`Especial telegrafiado: ${monster.telegraphedSpecial}.`] : []),
          ...tactics.map(({ cue, tactic }) => `Táctica: ${tactic} (señal: ${cue}).`),
        ].join(" "),
      };
    }),
    ...campaign.kit.clues.flatMap(({ id, prop }): RuleEntry[] => prop ? [{
      id: `item.${id}`, kind: "item", title: prop.name, source,
      text: `${prop.name}: lo tiene ${names.get(prop.holderNpcId) ?? prop.holderNpcId}${prop.openable ? "; se puede abrir" : ""}.`,
    }] : []),
  ];
}

export function currentScene(state: Projection, sessionId: string) {
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  return sceneId ? state.sceneWorld?.scenes.get(sceneId)?.definition : undefined;
}

/** The checks the kit authored for the active scene; a recall lists only what it tests, never its finding. */
export function sceneRuleEntries(state: Projection, sessionId: string): RuleEntry[] {
  const scene = currentScene(state, sessionId);
  if (!scene) return [];
  const source = `scene:${scene.id}`;
  return [
    ...(scene.checks ?? []).map(({ id, stat, skill, dc, reason, help }): RuleEntry => ({
      id: `check.${id}`, kind: "check", title: reason, source,
      text: `Prueba autorizada ${id}: ${stat}${skill ? ` (${SKILL_LABELS[skill]})` : ""} contra DC ${dc}. ${reason}${help ? ` Ayuda: ${help}` : ""}`,
    })),
    ...(scene.recalls ?? []).map(({ id, subject, stat, skill, difficulty }): RuleEntry => ({
      id: `recall.${id}`, kind: "check", title: subject, source,
      text: `Recuerdo ${id} sobre ${subject}: ${stat} (${SKILL_LABELS[skill]}), ${difficulty} (DC ${DIFFICULTIES[difficulty]}).`,
    })),
  ];
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const STOPWORDS = new Set(["the", "and", "una", "uno", "los", "las", "del", "con", "por", "para", "que", "como", "cuando", "puede", "pueden", "esta", "este", "eso", "hay"]);
/** Five-letter stems let plurals and inflections meet ("ventajas" finds "Ventaja"). */
const stems = (text: string) => new Set((fold(text).match(/[a-z0-9]+/g) ?? [])
  .filter((word) => word.length > 2 && !STOPWORDS.has(word)).map((word) => word.slice(0, 5)));

/** Ranks entries by how many query stems hit their title (weighted) and text. */
export function searchRules(entries: readonly RuleEntry[], query: string, options: { kinds?: readonly RuleEntryKind[]; limit?: number } = {}) {
  const wanted = [...stems(query)];
  return entries
    .filter(({ kind }) => !options.kinds?.length || options.kinds.includes(kind))
    .map((entry, order) => {
      const title = stems(entry.title);
      const text = stems(entry.text);
      return { entry, order, score: wanted.reduce((sum, stem) => sum + (title.has(stem) ? 3 : 0) + (text.has(stem) ? 1 : 0), 0) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, options.limit ?? 5)
    .map(({ entry }) => entry);
}

let manual: readonly RuleEntry[] | undefined;
export function loadRulesManual(): readonly RuleEntry[] {
  manual ??= parseRulesManual(readFileSync(RULES_DOC, "utf8"));
  return manual;
}

/** Every entry the Rulekeeper may cite in this session: the manual, the engine's tables, the kit and the active scene. */
export function ruleEntries(state: Projection, sessionId: string): RuleEntry[] {
  return [...loadRulesManual(), ...engineRuleEntries(), ...kitRuleEntries(state), ...sceneRuleEntries(state, sessionId)];
}

/** Whether every citation names a public rule: the manual or the engine's tables, never the kit's creatures or scene checks. */
export function citesPublicRules(citations: readonly string[]) {
  const ids = new Set([...loadRulesManual(), ...engineRuleEntries()].map(({ id }) => id));
  return citations.every((id) => ids.has(id));
}
