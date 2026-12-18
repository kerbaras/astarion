import { readFileSync } from "node:fs";
import type { Projection } from "@astarion/engine";
import {
  ARMORS, builtinPreset, CONSUMABLES, DIFFICULTIES, JOB_SKILLS, MONSTER_RANKS, SKILL_LABELS, WEAPONS,
} from "@astarion/engine/rulesets/d20";
import type { DiceSpec } from "@astarion/engine/rulesets/d20";
import { dnd5eCatalog } from "@astarion/engine/rulesets/dnd5e";
import { uses5e } from "./dnd5e-runtime.js";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { kitBossForNpc, kitMonster } from "./combat-driver.js";

export type RuleEntryKind = "rule" | "spell" | "item" | "creature" | "check";

/** One citable piece of the manual the Rulekeeper consults: a rule, a job skill, an item, a stat block or a scene check. */
export type RuleEntry = { id: string; kind: RuleEntryKind; title: string; text: string; source: string; data?: object; aliases?: readonly string[] };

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
    ...Object.values(JOB_SKILLS).map((skill): RuleEntry => ({
      id: `spell.${skill.id}`, kind: "spell", title: skill.name, source, aliases: [skill.id],
      text: `${skill.name} (habilidad de ${skill.job}, nivel ${skill.tier}, ${skill.mpCost} PM): ${skill.summary}`,
      data: { ...skill, preset: builtinPreset(skill.id) },
    })),
    ...Object.values(WEAPONS).map((weapon): RuleEntry => ({
      id: `item.${weapon.id}`, kind: "item", title: weapon.name, source, aliases: [weapon.id], data: weapon,
      text: `${weapon.name}: daño ${dice(weapon.damage)} + ${weapon.stats.join(" o ")}; alcance máximo ${weapon.maxRange}; ${weapon.twoHanded ? "a dos manos" : "a una mano"}.`,
    })),
    ...Object.values(ARMORS).map((armor): RuleEntry => ({
      id: `item.${armor.id}`, kind: "item", title: armor.name, source, aliases: [armor.id], data: armor,
      text: `${armor.name}: +${armor.defBonus} DEF${armor.stealthDisadvantage ? "; Desventaja en Sigilo" : ""}.`,
    })),
    ...Object.values(CONSUMABLES).map((item): RuleEntry => ({
      id: `item.${item.id}`, kind: "item", title: item.name, source, aliases: [item.id],
      text: `${item.name}: recupera ${dice(item.dice)} + ${item.bonus} ${item.resource === "hp" ? "PV" : "PM"}; beberla cuesta la acción.`,
      data: { ...item, preset: builtinPreset(item.id) },
    })),
    ...Object.values(MONSTER_RANKS).map((rank): RuleEntry => ({
      id: `creature.rank_${rank.rank}`, kind: "creature", title: `Monstruo de rango ${rank.rank}`, source, data: rank,
      aliases: [`rank_${rank.rank}`],
      text: `Monstruo de rango ${rank.rank}: ${rank.hp} PV, DEF ${rank.def}, ataque ${signed(rank.attackBonus)}, daño ${dice(rank.damageDice)} + ${rank.damageBonus}, ${rank.actionsPerRound} acción(es) por ronda, ${rank.xp} XP.`,
    })),
  ];
}

/** The kit's NPC combat templates, boss variants and props. */
export function kitRuleEntries(state: Projection): RuleEntry[] {
  if (state.run.campaignPackage === undefined) return [];
  const campaign = parseAdventurePackage(state.run.campaignPackage);
  if (campaign.schemaVersion !== 2) return [];
  const names = new Map(campaign.kit.npcs.map(({ id, name }) => [id, name]));
  const source = `kit:${campaign.id}`;
  type Boss = CampaignPackageV2["kit"]["bosses"][number];
  const activeBosses = new Set<string>();
  const creature = (npcId: string, name: string, boss?: Boss, active = false): RuleEntry => {
    const monster = kitMonster(npcId, name, boss);
    const tactics = boss?.tactics ?? [];
    return {
      id: boss ? `creature.kit.${boss.id}` : `creature.npc.${npcId}`, kind: "creature",
      title: boss && !active ? `${name} (${boss.id})` : name, source,
      aliases: [...(active ? [npcId] : []), ...(boss ? [boss.id] : [])],
      text: [
        `${name} (${boss ? "jefe de " : ""}rango ${monster.rank}): ${monster.maxHp} PV, DEF ${monster.def}, ataque ${signed(monster.attackBonus)}, daño ${dice(monster.damageDice)} + ${monster.damageBonus}, ${monster.actionsPerRound} acciones por ronda, ${monster.xp} XP.`,
        ...monster.traits.map((trait) => `Rasgo: ${trait}.`),
        ...(monster.telegraphedSpecial ? [`Especial telegrafiado: ${monster.telegraphedSpecial}.`] : []),
        ...tactics.map(({ cue, tactic }) => `Táctica: ${tactic} (señal: ${cue}).`),
      ].join(" "),
      data: { ...monster, ...(boss && { tactics }) },
    };
  };
  return [
    ...campaign.kit.npcs.map(({ id, name }) => {
      const boss = kitBossForNpc(campaign.kit.bosses, id, state.generatedWorld?.bossId);
      if (boss) activeBosses.add(boss.id);
      return creature(id, name, boss, true);
    }),
    ...campaign.kit.bosses.filter(({ id }) => !activeBosses.has(id))
      .map((boss) => creature(boss.npcId, names.get(boss.npcId) ?? boss.npcId, boss)),
    ...campaign.kit.clues.flatMap(({ id, prop }): RuleEntry[] => prop ? [{
      id: `item.kit.${id}`, kind: "item", title: prop.name, source, aliases: [id],
      text: `${prop.name}: lo tiene ${names.get(prop.holderNpcId) ?? prop.holderNpcId}${prop.openable ? "; se puede abrir" : ""}.`,
      data: { id, name: prop.name, holderNpcId: prop.holderNpcId, openable: prop.openable === true },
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

/** Exact IDs and names return structured data; broader searches return ranked summaries. */
export function searchRules(entries: readonly RuleEntry[], query: string, options: { kinds?: readonly RuleEntryKind[]; limit?: number } = {}) {
  const candidates = entries.filter(({ kind }) => !options.kinds?.length || options.kinds.includes(kind));
  const normalized = fold(query.trim());
  const limit = options.limit ?? 5;
  const exactIds = candidates.filter(({ id }) => fold(id) === normalized);
  const aliases = exactIds.length ? exactIds : candidates.filter((entry) => entry.aliases?.some((alias) => fold(alias) === normalized));
  const exact = aliases.length ? aliases : candidates.filter(({ title }) => fold(title) === normalized);
  if (exact.length) return exact.slice(0, limit).map(({ aliases: _aliases, ...entry }) => entry);

  const wanted = [...stems(query)];
  return candidates
    .map((entry, order) => {
      const title = stems(entry.title);
      const text = stems(entry.text);
      return { entry, order, score: wanted.reduce((sum, stem) => sum + (title.has(stem) ? 3 : 0) + (text.has(stem) ? 1 : 0), 0) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ entry: { id, kind, title, text, source } }): RuleEntry => ({ id, kind, title, text, source }));
}

let manual: readonly RuleEntry[] | undefined;
export function loadRulesManual(): readonly RuleEntry[] {
  manual ??= parseRulesManual(readFileSync(RULES_DOC, "utf8"));
  return manual;
}

/** Every entry the Rulekeeper may cite in this session: the manual, the engine's tables, the kit and the active scene. */
export function ruleEntries(state: Projection, sessionId: string): RuleEntry[] {
  if (uses5e(state.run.ruleset)) return [
    { id: "5e-check", kind: "rule", title: "Ability checks and saving throws", source: "SRD 5.1",
      text: "Roll d20 plus the ability modifier and applicable proficiency bonus; meet or exceed the DC." },
    ...dnd5eCatalog.spells.map((spell): RuleEntry => ({ id: spell.id, kind: "spell", title: spell.name,
      text: spell.description.join("\n"), source: "SRD 5.1", data: spell })),
    ...dnd5eCatalog.monsters.map((monster): RuleEntry => ({ id: monster.id, kind: "creature", title: monster.name,
      text: [...monster.traits, ...monster.actions].join("\n"), source: "SRD 5.1", data: monster })),
  ];
  return [...loadRulesManual(), ...engineRuleEntries(), ...kitRuleEntries(state), ...sceneRuleEntries(state, sessionId)];
}

/** Whether every citation names a public rule: the manual or the engine's tables, never the kit's creatures or scene checks. */
export function citesPublicRules(citations: readonly string[]) {
  const ids = new Set([...loadRulesManual(), ...engineRuleEntries()].map(({ id }) => id));
  return citations.every((id) => ids.has(id));
}
