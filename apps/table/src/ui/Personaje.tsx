import { useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";
import type { Item, Seat, Sheet, StatId } from "../protocol/table";
import { STAT_IDS } from "../protocol/table";
import { signed } from "../dice/dice";
import type { RollPreset } from "./DiceTray";
import { STAT_INFO, TERMS, conditionInfo } from "./glossary";
import { Disc } from "./people";
import { Sheet as Layer, SheetSection } from "./Sheet";
import type { Info } from "./Sheet";
import { STAT_NAMES, jobLabel } from "./seats";

export type CharacterTab = "ficha" | "grimorio" | "bolso";
type Actions = { onInfo: (info: Info) => void; onRoll: (preset: RollPreset) => void; onUse: (text: string) => void };

const TABS: { id: CharacterTab; label: string }[] = [
  { id: "ficha", label: "Ficha" },
  { id: "grimorio", label: "Grimorio" },
  { id: "bolso", label: "Bolso" },
];

export function sheetCaption(sheet: Sheet) {
  return `${jobLabel(sheet.job, sheet.gender)}${!sheet.system || sheet.level > 0 ? ` · nivel ${sheet.level}` : ""}${sheet.down ? " · caído" : ""}`;
}

/** PV or PM as a flat bar: glyph, mono name, mono value. It never changes colour when low; «grave» says it. */
export function Meter({ kind, value, max, onInfo }: { kind: "hp" | "mp"; value: number; max: number; onInfo?: (info: Info) => void }) {
  const magic = kind === "mp";
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const low = !magic && ratio <= 0.25;
  const body = (
    <>
      <Icon name={magic ? "magic" : "heart"} />
      <span className="m-meter__name" aria-hidden="true">{magic ? "PM" : "PV"}</span>
      <span className="m-meter__track" role="meter" aria-label={magic ? "Puntos de maná" : "Puntos de vida"}
        aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value} de ${max}${low ? ", grave" : ""}`}>
        <span className="m-meter__fill" style={{ width: `${ratio * 100}%` }} />
      </span>
      <span className="m-meter__value" aria-hidden="true"><b>{value}</b>/{max}</span>
    </>
  );
  const className = `m-meter${magic ? " m-meter--magic" : ""}`;
  return onInfo
    ? <button type="button" className={`${className} meter-button`} onClick={() => onInfo(magic ? TERMS.PM : TERMS.PV)}>{body}</button>
    : <div className={className}>{body}</div>;
}

/** The top of Personaje: PV and PM. Systems without vitals show neither. */
export function Vitals({ sheet, onInfo }: { sheet: Sheet; onInfo: (info: Info) => void }) {
  if (sheet.system?.showVitals === false) return null;
  return (
    <div className="vitals">
      <Meter kind="hp" value={sheet.hp} max={sheet.maxHp} onInfo={onInfo} />
      {!sheet.system && <Meter kind="mp" value={sheet.mp} max={sheet.maxMp} onInfo={onInfo} />}
    </div>
  );
}

const CONDITION_ICON: Record<string, IconName> = { cansado: "moon", cansada: "moon", agotado: "moon" };

/** Estado: facts about the character as chips. Tapping a condition says what it does. */
function Estado({ sheet, onInfo }: { sheet: Sheet; onInfo: (info: Info) => void }) {
  const defense = sheet.system ? (sheet.system.showVitals !== false ? `${sheet.system.defenseLabel} ${sheet.defense}` : null)
    : sheet.defense !== undefined ? `Defensa ${sheet.defense}` : null;
  if (!sheet.down && sheet.conditions.length === 0 && !sheet.inspiration && !defense) return null;
  return (
    <>
      <SheetSection>Estado</SheetSection>
      <ul className="chips" aria-label="Estado">
        {sheet.down && <li><span className="m-chip"><Icon name="alert" />Caído</span></li>}
        {defense && (
          <li><button type="button" className="m-chip chip-button" disabled={Boolean(sheet.system)} onClick={() => onInfo(TERMS.DEF)}>{defense}</button></li>
        )}
        {sheet.conditions.map((condition) => {
          const info = conditionInfo(condition);
          const icon = CONDITION_ICON[condition];
          return (
            <li key={condition}>
              <button type="button" className="m-chip chip-button" onClick={() => onInfo({ eyebrow: "Estado", ...info })}>
                {icon && <Icon name={icon} />}{info.title}
              </button>
            </li>
          );
        })}
        {sheet.inspiration ? <li><span className="m-chip"><Icon name="flame" />Inspiración {sheet.inspiration}</span></li> : null}
      </ul>
    </>
  );
}

function Row({ title, note, end, className }: { title: string; note?: string; end?: ReactNode; className?: string }) {
  return (
    <li className={`m-row${className ? ` ${className}` : ""}`}>
      <span className="m-row__text">
        <span className="m-row__title">{title}</span>
        {note && <span className="m-row__note">{note}</span>}
      </span>
      {end}
    </li>
  );
}

const value = (text: string | number) => <span className="row-value">{text}</span>;
const use = (label: string, onClick: () => void) => <button type="button" className="m-btn m-btn--outline" onClick={onClick}>{label}</button>;

export function SheetPanel({ sheet, party, onInfo, onRoll }: { sheet: Sheet; party: Sheet[]; seats: Seat[] } & Actions) {
  const [stat, setStat] = useState<StatId>(STAT_IDS[0]);
  const allies = party.filter(({ id }) => id !== sheet.id);
  if (sheet.system) {
    const { label, attributes, facts, resources } = sheet.system;
    return (
      <>
        <SheetSection>Atributos · {label}</SheetSection>
        <ul className="rows">
          {attributes.map(({ label, value: score, detail }) => (
            <Row key={label} title={label.charAt(0).toUpperCase() + label.slice(1)} note={detail} end={value(score)} />
          ))}
          {facts.map(({ label, value: fact }) => <Row key={label} title={label} end={<span className="m-row__note">{fact}</span>} />)}
        </ul>
        {resources.length > 0 && (
          <>
            <SheetSection>Recursos</SheetSection>
            <ul className="rows">{resources.map(({ label, remaining, max }) => <Row key={label} title={label} end={value(`${remaining}/${max}`)} />)}</ul>
          </>
        )}
        <Estado sheet={sheet} onInfo={onInfo} />
        <Party allies={allies} />
      </>
    );
  }
  const name = STAT_NAMES[stat];
  return (
    <>
      <div className="m-stats" role="group" aria-label="Atributos">
        {STAT_IDS.map((id) => (
          <button key={id} type="button" className="m-stat" aria-pressed={stat === id} onClick={() => setStat(id)}>
            <span className="m-stat__value">{signed(sheet.stats[id])}</span>
            <span className="m-stat__name">{STAT_NAMES[id]}</span>
          </button>
        ))}
      </div>
      <SheetSection info={STAT_INFO[stat]} onInfo={onInfo}>{name}</SheetSection>
      <ul className="rows">
        <Row title={`Tirar ${name}`} note={`d20 ${signed(sheet.stats[stat])}`} end={use("Tirar", () => onRoll({ label: `Prueba de ${name}`, stat }))} />
      </ul>
      <SheetSection info={TERMS.Competencias} onInfo={onInfo}>
        Competencias{sheet.rank !== undefined && ` · Rango ${signed(sheet.rank)}`}
      </SheetSection>
      {sheet.skills.length === 0 ? <p className="sheet-text sheet-muted">Todavía no tenés competencias.</p> : (
        <ul className="rows">
          {sheet.skills.map((skill) => (
            <Row key={skill.id} title={skill.label} note="Entrenada" end={sheet.rank !== undefined && value(signed(sheet.rank))} />
          ))}
        </ul>
      )}
      <Estado sheet={sheet} onInfo={onInfo} />
      <Party allies={allies} />
    </>
  );
}

function Party({ allies }: { allies: Sheet[] }) {
  if (allies.length === 0) return null;
  return (
    <>
      <SheetSection>Grupo</SheetSection>
      <ul className="rows">
        {allies.map((member) => (
          <li key={member.id} className="m-row">
            <Disc name={member.name} down={member.down} />
            <span className="m-row__text">
              <span className="m-row__title">{member.name}</span>
              <span className="m-row__note">{sheetCaption(member)}</span>
            </span>
            {member.system?.showVitals !== false && value(`${member.hp}/${member.maxHp} PV`)}
          </li>
        ))}
      </ul>
    </>
  );
}

export function GrimoirePanel({ sheet, onInfo, onUse }: { sheet: Sheet } & Actions) {
  const learned = sheet.abilities.filter(({ learned }) => learned);
  const upcoming = sheet.abilities.filter(({ learned }) => !learned).sort((a, b) => a.tier - b.tier);
  return (
    <>
      <SheetSection info={TERMS.PM} onInfo={onInfo}>Tus dones · {sheet.mp} PM</SheetSection>
      {learned.length === 0 && <p className="sheet-text sheet-muted">Todavía no aprendiste dones.</p>}
      <ul className="rows">
        {learned.map((ability) => {
          const missing = ability.cost - sheet.mp;
          return (
            <Row key={ability.id} title={ability.name}
              note={`${ability.cost} PM · ${ability.summary}${missing > 0 ? ` · Te ${missing === 1 ? "falta 1 PM" : `faltan ${missing} PM`}` : ""}`}
              end={missing <= 0 && use("Usar", () => onUse(`Uso ${ability.name} `))} />
          );
        })}
      </ul>
      {upcoming.length > 0 && (
        <>
          <SheetSection>Próximos dones</SheetSection>
          <ul className="rows">
            {upcoming.map((ability) => (
              <Row key={ability.id} className="is-spent" title={ability.name} note={`Desde nivel ${ability.tier} · ${ability.summary}`} end={value(`${ability.cost} PM`)} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** The attack a weapon makes: the best of its stats plus Rango, and the same stat on damage. */
function weaponAttack(item: Item, sheet: Sheet) {
  if (!item.damage || !item.stats?.length || sheet.rank === undefined) return null;
  const stat = item.stats.reduce((best, id) => (sheet.stats[id] > sheet.stats[best] ? id : best));
  const bonus = sheet.stats[stat];
  return { hit: bonus + sheet.rank, damage: `${item.damage}${bonus === 0 ? "" : ` ${bonus > 0 ? "+" : "−"} ${Math.abs(bonus)}`}` };
}

export function PackPanel({ sheet, onInfo, onUse }: { sheet: Sheet } & Actions) {
  const { weapons, armor, consumables, coins } = sheet.inventory;
  const grouped = weapons.reduce<Item[][]>((groups, item) => {
    const group = groups.find(([first]) => first.id === item.id);
    if (group) group.push(item);
    else groups.push([item]);
    return groups;
  }, []);
  return (
    <>
      <SheetSection info={TERMS.Dados} onInfo={onInfo}>Equipo</SheetSection>
      <ul className="rows">
        {grouped.map((copies) => {
          const item = copies[0];
          const attack = weaponAttack(item, sheet);
          return (
            <Row key={item.id} title={`${item.name}${copies.length > 1 ? ` × ${copies.length}` : ""}`}
              note={attack ? `Ataque ${signed(attack.hit)} · daño ${attack.damage}` : item.detail}
              end={attack && use("Atacar", () => onUse(`Ataco con ${item.name} `))} />
          );
        })}
        {armor.map((item) => <Row key={item.id} title={item.name} note={`${item.detail}${item.equipped ? " · puesta" : ""}`} />)}
      </ul>
      {consumables.length > 0 && (
        <>
          <SheetSection>Consumibles</SheetSection>
          <ul className="rows">
            {consumables.map((item) => (
              <Row key={item.id} className={item.count === 0 ? "is-spent" : undefined} title={`${item.name} × ${item.count}`} note={item.detail}
                end={item.count > 0 && use("Usar", () => onUse(`Tomo una ${item.name.toLowerCase()} `))} />
            ))}
          </ul>
        </>
      )}
      <ul className="rows"><Row title="Monedas" end={value(coins)} /></ul>
    </>
  );
}

type PersonajeProps = Actions & {
  sheet?: Sheet;
  name: string;
  party: Sheet[];
  seats: Seat[];
  tab: CharacterTab;
  onTab: (tab: CharacterTab) => void;
  onClose: () => void;
};

/** Personaje: who you are, PV and PM, then Ficha, Grimorio and Bolso. */
export function PersonajeSheet({ sheet, name, party, seats, tab, onTab, onClose, ...actions }: PersonajeProps) {
  const tabs = sheet?.system ? TABS.filter(({ id }) => id === "ficha") : TABS;
  return (
    <Layer label="Personaje" className="personaje" onClose={onClose}
      lead={<Disc name={sheet?.name ?? name} large down={sheet?.down} />}
      title={<span className="sheet-name__stack"><span>{sheet?.name ?? name}</span>{sheet && <span className="sheet-sub">{sheetCaption(sheet)}</span>}</span>}>
      {sheet ? (
        <>
          <Vitals sheet={sheet} onInfo={actions.onInfo} />
          {tabs.length > 1 && (
            <div className="m-tabs" role="group" aria-label="Secciones del personaje">
              {tabs.map((option) => (
                <button key={option.id} type="button" className="m-tab" aria-pressed={tab === option.id} onClick={() => onTab(option.id)}>
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <div className="tab-panel">
            {(tab === "ficha" || tabs.length === 1) && <SheetPanel sheet={sheet} party={party} seats={seats} {...actions} />}
            {tab === "grimorio" && tabs.length > 1 && <GrimoirePanel sheet={sheet} {...actions} />}
            {tab === "bolso" && tabs.length > 1 && <PackPanel sheet={sheet} {...actions} />}
          </div>
        </>
      ) : (
        <p className="sheet-text sheet-muted">Tu ficha llega con la primera escena.</p>
      )}
    </Layer>
  );
}

