import { ChevronDown, Coins, FlaskConical, Info as InfoIcon, Lock, Map as MapIcon, Shield } from "lucide-react";
import type { ReactNode } from "react";
import type { Handout, Item, Seat, Sheet, StatId } from "../protocol/table";
import { STAT_IDS } from "../protocol/table";
import { signed } from "../dice/dice";
import type { Info } from "./BottomSheet";
import type { RollPreset } from "./DiceTray";
import { STAT_INFO, TERMS, conditionInfo } from "./glossary";
import type { Entry } from "./glossary";
import { ConditionChips, Meter } from "./Vitals";
import { STAT_NAMES, jobLabel, seatHue, weaponIcon } from "./seats";

type Actions = { onInfo: (info: Info) => void; onRoll: (preset: RollPreset) => void; onUse: (text: string) => void };

function Label({ children, info, onInfo }: { children: ReactNode; info?: Entry; onInfo: (info: Info) => void }) {
  return (
    <h2 className="section-label">
      {children}
      {info && (
        <button type="button" className="label-info" onClick={() => onInfo(info)} aria-label={`Qué es: ${info.title}`}>
          <InfoIcon size={13} />
        </button>
      )}
    </h2>
  );
}

export function SheetPanel({ sheet, party, seats, onInfo, onRoll }: { sheet: Sheet; party: Sheet[]; seats: Seat[] } & Actions) {
  if (sheet.dnd5e) {
    const { abilities, slots, death } = sheet.dnd5e;
    return (
      <div className="panel-body">
        <section>
          <Label onInfo={onInfo}>Atributos · D&D 5e</Label>
          <div className="stats">{Object.entries(abilities).map(([id, score]) => (
            <div className="stat" key={id}><span className="stat-value">{score}</span>
              <span className="stat-id">{id.toUpperCase()}</span><span className="stat-name">{signed(Math.floor((score - 10) / 2))}</span>
            </div>
          ))}</div>
        </section>
        <section className="facts">
          <div><span>Clase de armadura</span><strong>{sheet.defense}</strong></div>
          <div><span>Puntos de vida</span><strong>{sheet.hp}/{sheet.maxHp}</strong></div>
          <div><span>Salvaciones de muerte</span><strong>{death.dead ? "Muerto" : death.stable ? "Estable" : `${death.successes} éxitos / ${death.failures} fallos`}</strong></div>
        </section>
        <section>
          <Label onInfo={onInfo}>Espacios de conjuro</Label>
          {slots.length ? <ul className="chips">{slots.map(({ level, remaining, max, pact }) =>
            <li key={`${level}-${pact ?? false}`}>{pact ? "Pacto · " : ""}Nivel {level}: {remaining}/{max}</li>)}</ul> : <p>Ninguno</p>}
          <ConditionChips sheet={sheet} onInfo={onInfo} />
        </section>
      </div>
    );
  }
  const statInfo = (stat: StatId): Info => ({
    eyebrow: `Atributo · ${stat}`,
    title: STAT_INFO[stat].title,
    body: STAT_INFO[stat].body,
    action: { label: `Tirar d20 ${signed(sheet.stats[stat])}`, run: () => onRoll({ label: `Prueba de ${STAT_NAMES[stat]}`, stat }) },
  });
  const allies = party.filter(({ id }) => id !== sheet.id);
  return (
    <div className="panel-body">
      <section>
        <Label onInfo={onInfo}>Atributos</Label>
        <div className="stats">
          {STAT_IDS.map((stat) => (
            <button key={stat} type="button" className="stat" onClick={() => onInfo(statInfo(stat))}>
              <span className="stat-value">{signed(sheet.stats[stat])}</span>
              <span className="stat-id">{stat}</span>
              <span className="stat-name">{STAT_NAMES[stat]}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="facts">
        <button type="button" onClick={() => onInfo(TERMS.DEF)}><span>Defensa</span><strong>{sheet.defense ?? "—"}</strong></button>
        <button type="button" onClick={() => onInfo(TERMS.Rango)}><span>Rango</span><strong>{sheet.rank === undefined ? "—" : signed(sheet.rank)}</strong></button>
        <button type="button" onClick={() => onInfo(TERMS.PX)}><span>Nivel {sheet.level}</span><strong>{sheet.xp} PX</strong></button>
        {sheet.inspiration !== undefined && <div><span>Inspiración</span><strong>{sheet.inspiration}</strong></div>}
      </section>
      <section>
        <Label info={TERMS.Competencias} onInfo={onInfo}>Competencias</Label>
        {sheet.rank !== undefined && <p className="section-note">En estas pruebas sumás tu Rango ({signed(sheet.rank)}) al atributo.</p>}
        <ul className="chips">
          {sheet.skills.map((skill) => <li key={skill.id}>{skill.label}</li>)}
        </ul>
      </section>
      {(sheet.down || sheet.conditions.length > 0) && (
        <section>
          <Label onInfo={onInfo}>Estados</Label>
          <ul className="condition-list">
            {sheet.down && <li><strong>Caído</strong><span>Estás inconsciente hasta que alguien te ayude.</span></li>}
            {sheet.conditions.map((condition) => {
              const { title, body } = conditionInfo(condition);
              return <li key={condition}><strong>{title}</strong><span>{body}</span></li>;
            })}
          </ul>
        </section>
      )}
      {allies.length > 0 && (
        <section>
          <Label onInfo={onInfo}>Grupo</Label>
          <ul className="party">
            {allies.map((member) => (
              <li key={member.id} style={{ "--hue": seatHue(seats, member.id) } as React.CSSProperties}>
                <span className="avatar" aria-hidden>{member.name.charAt(0)}</span>
                <span className="party-name">
                  <strong>{member.name}</strong>
                  <span>{jobLabel(member.job, member.gender)}</span>
                </span>
                <Meter kind="hp" value={member.hp} max={member.maxHp} compact />
                <ConditionChips sheet={member} onInfo={onInfo} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function GrimoirePanel({ sheet, onInfo, onUse }: { sheet: Sheet } & Actions) {
  const learned = sheet.abilities.filter(({ learned }) => learned);
  const tiers = [...new Set(sheet.abilities.filter(({ learned }) => !learned).map(({ tier }) => tier))].sort((a, b) => a - b);
  return (
    <div className="panel-body">
      <section>
        <Label info={TERMS.PM} onInfo={onInfo}>Tus dones</Label>
        {learned.map((ability) => {
          const missing = ability.cost - sheet.mp;
          return (
            <article key={ability.id} className="ability">
              <header>
                <h3>{ability.name}</h3>
                <span className="cost">{ability.cost} PM</span>
              </header>
              <p>{ability.summary}</p>
              <footer>
                {missing > 0 ? (
                  <span className="short-note">Te {missing === 1 ? "falta 1 PM" : `faltan ${missing} PM`}: tenés {sheet.mp} de {ability.cost}</span>
                ) : (
                  <button type="button" className="use" onClick={() => onUse(`Uso ${ability.name} `)}>Usar</button>
                )}
              </footer>
            </article>
          );
        })}
      </section>
      {tiers.length > 0 && (
        <section>
          <Label onInfo={onInfo}>Próximos dones</Label>
          <p className="section-note">Al llegar a cada nivel vas a elegir uno de estos dones.</p>
          {tiers.map((tier) => {
            const options = sheet.abilities.filter((ability) => !ability.learned && ability.tier === tier);
            return (
              <details key={tier} className="tier">
                <summary>
                  <Lock size={14} />
                  <span><strong>Nivel {tier}</strong>{options.map(({ name }) => name).join(" · ")}</span>
                  <ChevronDown size={16} className="chevron" />
                </summary>
                {options.map((ability) => (
                  <article key={ability.id} className="ability locked">
                    <header>
                      <h3>{ability.name}</h3>
                      <span className="cost">{ability.cost} PM</span>
                    </header>
                    <p>{ability.summary}</p>
                  </article>
                ))}
              </details>
            );
          })}
        </section>
      )}
    </div>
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
  return (
    <div className="panel-body">
      <section>
        <Label info={TERMS.Dados} onInfo={onInfo}>Equipo</Label>
        <ul className="items">
          {grouped.map((copies) => {
            const item = copies[0];
            const Icon = weaponIcon(item.id);
            const attack = weaponAttack(item, sheet);
            return (
              <li key={item.id}>
                <span className="item-icon"><Icon size={18} /></span>
                <span className="item-text">
                  <strong>{item.name}{copies.length > 1 && <span className="count"> × {copies.length}</span>}</strong>
                  <span>{attack ? `Ataque ${signed(attack.hit)} · Daño ${attack.damage}` : item.detail}</span>
                </span>
                {attack && (
                  <button type="button" className="use" onClick={() => onUse(`Ataco con ${item.name} `)}>
                    Atacar
                  </button>
                )}
              </li>
            );
          })}
          {armor.map((item) => (
            <li key={item.id}>
              <span className="item-icon"><Shield size={18} /></span>
              <span className="item-text"><strong>{item.name}</strong><span>{item.detail}{item.equipped && " · Puesta"}</span></span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <Label onInfo={onInfo}>Consumibles</Label>
        <ul className="items">
          {consumables.map((item) => (
            <li key={item.id} className={item.count === 0 ? "spent" : undefined}>
              <span className={`item-icon potion-${item.id}`}><FlaskConical size={18} /></span>
              <span className="item-text">
                <strong>{item.name} <span className="count">× {item.count}</span></strong>
                <span>{item.detail}</span>
              </span>
              {item.count > 0 && (
                <button type="button" className="use" onClick={() => onUse(`Tomo una ${item.name.toLowerCase()} `)}>Usar</button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="purse">
        <Coins size={18} /> <span>Monedas</span> <strong>{coins}</strong>
      </section>
    </div>
  );
}

export function MapsPanel({ handouts, onOpen }: { handouts: Handout[]; onOpen: (handout: Handout) => void }) {
  if (handouts.length === 0) {
    return (
      <div className="panel-body empty-state">
        <MapIcon size={32} strokeWidth={1.2} />
        <p>El DM todavía no compartió mapas ni imágenes.</p>
      </div>
    );
  }
  return (
    <div className="panel-body">
      <h2 className="section-label">Mapas e imágenes del DM</h2>
      <div className="gallery">
        {[...handouts].reverse().map((handout) => (
          <button key={handout.id} type="button" className="gallery-item" onClick={() => onOpen(handout)}>
            <img src={handout.src} alt="" loading="lazy" />
            <span>
              <span className="eyebrow">{handout.kind === "map" ? "Mapa" : "Imagen"}</span>
              <strong>{handout.title}</strong>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
