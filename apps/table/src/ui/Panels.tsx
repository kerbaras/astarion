import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";
import type { Item, Seat, Sheet, StatId } from "../protocol/table";
import { STAT_IDS } from "../protocol/table";
import { signed } from "../dice/dice";
import type { Info } from "./BottomSheet";
import type { RollPreset } from "./DiceTray";
import { STAT_INFO, TERMS } from "./glossary";
import type { Entry } from "./glossary";
import { Disc, Meter, sheetCaption } from "./Vitals";
import { STAT_NAMES, seatClass } from "./seats";

type Actions = { onInfo: (info: Info) => void; onRoll: (preset: RollPreset) => void; onUse: (text: string) => void };

function Section({ children, info, onInfo }: { children: ReactNode; info?: Entry; onInfo: (info: Info) => void }) {
  return (
    <h3 className="a-section section-head">
      {children}
      {info && (
        <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={() => onInfo(info)} aria-label={`Qué es: ${info.title}`}>
          Qué es
        </button>
      )}
    </h3>
  );
}

function Row({ icon, title, note, aside, className }: { icon?: IconName; title: ReactNode; note?: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <li className={`a-row a-row--compact${className ? ` ${className}` : ""}`}>
      {icon && <Icon name={icon} />}
      <span className="a-row__text">
        <span className="a-row__title">{title}</span>
        {note && <span className="a-row__note">{note}</span>}
      </span>
      {aside}
    </li>
  );
}

export function SheetPanel({ sheet, party, seats, onInfo, onRoll }: { sheet: Sheet; party: Sheet[]; seats: Seat[] } & Actions) {
  const allies = party.filter(({ id }) => id !== sheet.id);
  if (sheet.system) {
    const { label, attributes, facts, resources } = sheet.system;
    return (
      <>
        <Section onInfo={onInfo}>Atributos · {label}</Section>
        <div className="a-stats">
          {attributes.map(({ label, value, detail }) => (
            <div className="a-stat" key={label} title={detail}>
              <span className="a-stat__value">{value}</span>
              <span className="a-stat__label">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
            </div>
          ))}
        </div>
        {facts.length > 0 && <ul className="a-list">{facts.map(({ label, value }) => <Row key={label} title={label} aside={<span className="a-row__mod">{value}</span>} />)}</ul>}
        {resources.length > 0 && (
          <>
            <Section onInfo={onInfo}>Recursos</Section>
            <ul className="a-list">{resources.map(({ label, remaining, max }) => <Row key={label} title={label} aside={<span className="a-row__mod">{remaining}/{max}</span>} />)}</ul>
          </>
        )}
        <Party allies={allies} seats={seats} />
      </>
    );
  }
  const statInfo = (stat: StatId): Info => ({
    eyebrow: "Característica",
    title: STAT_INFO[stat].title,
    body: STAT_INFO[stat].body,
    action: { label: `Tirar d20 ${signed(sheet.stats[stat])}`, run: () => onRoll({ label: `Prueba de ${STAT_NAMES[stat]}`, stat }) },
  });
  return (
    <>
      <div className="a-stats">
        {STAT_IDS.map((stat) => (
          <button key={stat} type="button" className="a-stat" onClick={() => onInfo(statInfo(stat))}>
            <span className="a-stat__value">{signed(sheet.stats[stat])}</span>
            <span className="a-stat__label">{STAT_NAMES[stat]}</span>
          </button>
        ))}
      </div>
      <p className="a-caption stat-hint">Tocá una característica para ver qué hace o tirar con ella.</p>
      <Section info={TERMS.Competencias} onInfo={onInfo}>Competencias</Section>
      {sheet.rank !== undefined && <p className="a-caption tab-intro">En estas pruebas sumás tu Rango ({signed(sheet.rank)}).</p>}
      <ul className="skill-chips">
        {sheet.skills.map((skill) => <li key={skill.id} className="a-chip">{skill.label}</li>)}
      </ul>
      <ul className="a-list facts-list">
        <li className="a-row a-row--compact">
          <button type="button" className="row-button" onClick={() => onInfo(TERMS.Rango)}>
            <span className="a-row__text"><span className="a-row__title">Rango</span><span className="a-row__note">Se suma a ataques y competencias</span></span>
            <span className="a-row__mod">{sheet.rank === undefined ? "—" : signed(sheet.rank)}</span>
          </button>
        </li>
        <li className="a-row a-row--compact">
          <button type="button" className="row-button" onClick={() => onInfo(TERMS.PX)}>
            <span className="a-row__text"><span className="a-row__title">Nivel {sheet.level}</span><span className="a-row__note">Experiencia</span></span>
            <span className="a-row__mod">{sheet.xp} PX</span>
          </button>
        </li>
      </ul>
      <Party allies={allies} seats={seats} />
    </>
  );
}

function Party({ allies, seats }: { allies: Sheet[]; seats: Seat[] }) {
  if (allies.length === 0) return null;
  return (
    <>
      <h3 className="a-section">Grupo</h3>
      <ul className="a-list party">
        {allies.map((member) => (
          <li key={member.id} className="a-row a-row--compact">
            <Disc name={member.name} seat={seatClass(seats, member.id)} down={member.down} />
            <span className="a-row__text">
              <span className="a-row__title">{member.name}</span>
              <span className="a-row__note">{sheetCaption(member)}</span>
            </span>
            {member.system?.showVitals !== false && <Meter kind="hp" value={member.hp} max={member.maxHp} />}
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
      <Section info={TERMS.PM} onInfo={onInfo}>Tus dones · {sheet.mp} PM</Section>
      {learned.length === 0 && <p className="t-body t-muted">Todavía no aprendiste dones.</p>}
      <ul className="a-list">
        {learned.map((ability) => {
          const missing = ability.cost - sheet.mp;
          return (
            <li key={ability.id} className={`a-row gift${missing > 0 ? " is-short" : ""}`}>
              <span className="a-row__text">
                <span className="a-row__title">{ability.name} <span className="a-row__cost">{ability.cost} PM</span></span>
                <span className="a-row__note">{ability.summary}</span>
                {missing > 0 && <span className="a-row__note">Te {missing === 1 ? "falta 1 PM" : `faltan ${missing} PM`}</span>}
              </span>
              {missing <= 0 && (
                <button type="button" className="a-btn a-btn--secondary a-btn--sm" onClick={() => onUse(`Uso ${ability.name} `)}>Usar</button>
              )}
            </li>
          );
        })}
      </ul>
      {upcoming.length > 0 && (
        <>
          <h3 className="a-section">Próximos dones</h3>
          <ul className="a-list">
            {upcoming.map((ability) => (
              <Row key={ability.id} className="is-spent" title={ability.name}
                note={`Desde nivel ${ability.tier} · ${ability.summary}`} aside={<span className="a-row__cost">{ability.cost} PM</span>} />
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
  return { stat, hit: bonus + sheet.rank, damage: `${item.damage}${bonus === 0 ? "" : ` ${bonus > 0 ? "+" : "−"} ${Math.abs(bonus)}`}` };
}

export function PackPanel({ sheet, onInfo, onUse }: { sheet: Sheet } & Actions) {
  const { weapons, armor, consumables, coins } = sheet.inventory;
  const grouped = weapons.reduce<Item[][]>((groups, item) => {
    const group = groups.find(([first]) => first.id === item.id);
    if (group) group.push(item);
    else groups.push([item]);
    return groups;
  }, []);
  const use = (label: string, text: string) => (
    <button type="button" className="a-btn a-btn--secondary a-btn--sm" onClick={() => onUse(text)}>{label}</button>
  );
  return (
    <>
      <Section info={TERMS.Dados} onInfo={onInfo}>Equipo</Section>
      <ul className="a-list">
        {grouped.map((copies) => {
          const item = copies[0];
          const attack = weaponAttack(item, sheet);
          return (
            <Row key={item.id} icon="sword" title={`${item.name}${copies.length > 1 ? ` × ${copies.length}` : ""}`}
              note={attack ? `Ataque ${signed(attack.hit)} · daño ${attack.damage}` : item.detail}
              aside={attack && use("Atacar", `Ataco con ${item.name} `)} />
          );
        })}
        {armor.map((item) => (
          <Row key={item.id} icon="shield" title={item.name} note={`${item.detail}${item.equipped ? " · puesta" : ""}`} />
        ))}
      </ul>
      {consumables.length > 0 && (
        <>
          <h3 className="a-section">Consumibles</h3>
          <ul className="a-list">
            {consumables.map((item) => (
              <Row key={item.id} icon="pouch" className={item.count === 0 ? "is-spent" : undefined}
                title={`${item.name} × ${item.count}`} note={item.detail}
                aside={item.count > 0 && use("Usar", `Tomo una ${item.name.toLowerCase()} `)} />
            ))}
          </ul>
        </>
      )}
      <p className="coins">Monedas <b>{coins}</b></p>
    </>
  );
}
