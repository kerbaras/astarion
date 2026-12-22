import { useState } from "react";
import type { ReactNode } from "react";
import { Avatar, Button, Chip, IconButton, ListRow, Meter, StatCell, Tabs } from "../design/astarion";
import type { IconName } from "../design/astarion";
import type { Item, Seat, Sheet, StatId } from "../protocol/table";
import { STAT_IDS } from "../protocol/table";
import { signed } from "../dice/dice";
import type { RollPreset } from "./DiceTray";
import { STAT_INFO, TERMS, conditionInfo } from "./glossary";
import { Sheet as Layer, SheetSection, useDocked } from "./Sheet";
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

const initial = (name: string) => name.charAt(0).toUpperCase();

/** The top of Personaje: PV and PM. Systems without vitals show neither. */
export function Vitals({ sheet, onInfo }: { sheet: Sheet; onInfo?: (info: Info) => void }) {
  if (sheet.system?.showVitals === false) return null;
  const vital = (meter: ReactNode, info: Info) => (onInfo
    ? <button type="button" className="meter-button" onClick={() => onInfo(info)}>{meter}</button>
    : meter);
  return (
    <div className="vitals">
      {vital(<Meter icon="heart" tag="PV" label="Puntos de vida" value={sheet.hp} max={sheet.maxHp} />, TERMS.PV)}
      {!sheet.system && vital(<Meter icon="diamond" tag="PM" label="Puntos de magia" value={sheet.mp} max={sheet.maxMp} tone="magic" />, TERMS.PM)}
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
        {sheet.down && <li><Chip icon="alert">Caído</Chip></li>}
        {defense && (
          <li><button type="button" className="chip-button" disabled={Boolean(sheet.system)} onClick={() => onInfo(TERMS.DEF)}><Chip>{defense}</Chip></button></li>
        )}
        {sheet.conditions.map((condition) => {
          const info = conditionInfo(condition);
          return (
            <li key={condition}>
              <button type="button" className="chip-button" onClick={() => onInfo({ eyebrow: "Estado", ...info })}>
                <Chip icon={CONDITION_ICON[condition]}>{info.title}</Chip>
              </button>
            </li>
          );
        })}
        {sheet.inspiration ? <li><Chip icon="flame">Inspiración {sheet.inspiration}</Chip></li> : null}
      </ul>
    </>
  );
}

const use = (label: string, onClick: () => void) => <Button variant="outline" onClick={onClick}>{label}</Button>;

export function SheetPanel({ sheet, party, onInfo, onRoll }: { sheet: Sheet; party: Sheet[]; seats: Seat[] } & Actions) {
  const [stat, setStat] = useState<StatId>(STAT_IDS[0]);
  const allies = party.filter(({ id }) => id !== sheet.id);
  if (sheet.system) {
    const { label, attributes, facts, resources } = sheet.system;
    return (
      <>
        <SheetSection>Atributos · {label}</SheetSection>
        <div className="rows">
          {attributes.map(({ label, value: score, detail }) => (
            <ListRow key={label} title={label.charAt(0).toUpperCase() + label.slice(1)} meta={detail} figure={score} />
          ))}
          {facts.map(({ label, value: fact }) => <ListRow key={label} title={label} trailing={fact} />)}
        </div>
        {resources.length > 0 && (
          <>
            <SheetSection>Recursos</SheetSection>
            <div className="rows">{resources.map(({ label, remaining, max }) => <ListRow key={label} title={label} figure={`${remaining}/${max}`} />)}</div>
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
      <div className="as-statgrid" role="group" aria-label="Atributos">
        {STAT_IDS.map((id, index) => (
          <StatCell key={id} value={signed(sheet.stats[id])} label={STAT_NAMES[id]} span={index < 3 ? 2 : 3} selected={stat === id} onClick={() => setStat(id)} />
        ))}
      </div>
      <SheetSection info={STAT_INFO[stat]} onInfo={onInfo}>{name}</SheetSection>
      <div className="rows">
        <ListRow title={`Tirar ${name}`} meta="d20" figure={signed(sheet.stats[stat])} divider={false}
          trailing={use("Tirar", () => onRoll({ label: `Prueba de ${name}`, stat }))} />
      </div>
      <SheetSection info={TERMS.Competencias} onInfo={onInfo}>
        Competencias{sheet.rank !== undefined && ` · Rango ${signed(sheet.rank)}`}
      </SheetSection>
      {sheet.skills.length === 0 ? <p className="sheet-text sheet-muted">Todavía no tenés competencias.</p> : (
        <div className="rows">
          {sheet.skills.map((skill, index) => (
            <ListRow key={skill.id} title={skill.label} meta="Entrenada" figure={sheet.rank !== undefined ? signed(sheet.rank) : undefined}
              divider={index < sheet.skills.length - 1} />
          ))}
        </div>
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
      <div className="rows">
        {allies.map((member, index) => (
          <ListRow key={member.id} leading={<Avatar initial={initial(member.name)} />} title={member.name} meta={sheetCaption(member)}
            trailing={member.system?.showVitals !== false ? `${member.hp}/${member.maxHp} PV` : undefined} divider={index < allies.length - 1} />
        ))}
      </div>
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
      <div className="rows">
        {learned.map((ability) => {
          const missing = ability.cost - sheet.mp;
          return (
            <ListRow key={ability.id} title={ability.name}
              meta={`${ability.cost} PM · ${ability.summary}${missing > 0 ? ` · Te ${missing === 1 ? "falta 1 PM" : `faltan ${missing} PM`}` : ""}`}
              trailing={missing <= 0 && use("Usar", () => onUse(`Uso ${ability.name} `))} />
          );
        })}
      </div>
      {upcoming.length > 0 && (
        <>
          <SheetSection>Próximos dones</SheetSection>
          <div className="rows">
            {upcoming.map((ability) => (
              <ListRow key={ability.id} className="is-spent" title={ability.name} meta={`Desde nivel ${ability.tier} · ${ability.summary}`} figure={`${ability.cost} PM`} />
            ))}
          </div>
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
  const { weapons, armor, consumables, items = [], coins } = sheet.inventory;
  const grouped = weapons.reduce<Item[][]>((groups, item) => {
    const group = groups.find(([first]) => first.id === item.id);
    if (group) group.push(item);
    else groups.push([item]);
    return groups;
  }, []);
  return (
    <>
      <SheetSection info={TERMS.Dados} onInfo={onInfo}>Equipo</SheetSection>
      <div className="rows">
        {grouped.map((copies) => {
          const item = copies[0];
          const attack = weaponAttack(item, sheet);
          return (
            <ListRow key={item.id} title={`${item.name}${copies.length > 1 ? ` × ${copies.length}` : ""}`}
              meta={attack ? `Ataque ${signed(attack.hit)} · daño ${attack.damage}` : item.detail}
              trailing={attack && use("Atacar", () => onUse(`Ataco con ${item.name} `))} />
          );
        })}
        {armor.map((item) => <ListRow key={item.id} title={item.name} meta={`${item.detail}${item.equipped ? " · puesta" : ""}`} />)}
      </div>
      {consumables.length > 0 && (
        <>
          <SheetSection>Consumibles</SheetSection>
          <div className="rows">
            {consumables.map((item) => (
              <ListRow key={item.id} className={item.count === 0 ? "is-spent" : undefined} title={`${item.name} × ${item.count}`} meta={item.detail}
                trailing={item.count > 0 && use("Usar", () => onUse(`Tomo una ${item.name.toLowerCase()} `))} />
            ))}
          </div>
        </>
      )}
      {items.length > 0 && (
        <>
          <SheetSection>Objetos</SheetSection>
          <div className="rows">
            {items.map((item) => <ListRow key={item.id} title={item.count > 1 ? `${item.name} × ${item.count}` : item.name} />)}
          </div>
        </>
      )}
      <div className="rows"><ListRow title="Monedas" figure={coins} divider={false} /></div>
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
  const shown = sheet?.name ?? name;
  const docked = useDocked();
  return (
    <Layer label="Personaje" className="personaje" top={101} onClose={onClose}
      header={
        <header className="personaje-head">
          <Avatar initial={initial(shown)} size={52} />
          <div className="personaje-head__text">
            <h1 className="personaje-head__name">{shown}</h1>
            {sheet && <span className="personaje-head__meta">{sheetCaption(sheet)}</span>}
          </div>
          {!docked && <IconButton icon="x" align="end" label="Cerrar" onClick={onClose} />}
        </header>
      }>
      {sheet ? (
        <>
          <Vitals sheet={sheet} onInfo={actions.onInfo} />
          {tabs.length > 1 && <Tabs className="personaje-tabs" label="Secciones del personaje" items={tabs} value={tab} onChange={onTab} />}
          <div className="tab-panel" role={tabs.length > 1 ? "tabpanel" : undefined}>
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
