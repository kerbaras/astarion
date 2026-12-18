import { ChevronRight, Lock } from "lucide-react";
import { useState } from "react";
import { CHARACTERS } from "../data/characters";
import { seat, STAT_NAMES, STAT_ORDER } from "../data/party";
import type { Character, Gift, Item } from "../data/types";
import type { PersonajeTab } from "../hooks/useSheets";
import { useTable } from "../state/context";
import { Disc } from "../ui/Disc";
import { Bolso, Defensa, Grimorio, Inspiracion } from "../ui/Glyphs";
import { Meter } from "../ui/Meter";

export const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : "0");

const TABS: { id: PersonajeTab; label: string }[] = [
  { id: "ficha", label: "Ficha" },
  { id: "grimorio", label: "Grimorio" },
  { id: "bolso", label: "Bolso" },
];

export function Personaje({ initialTab = "ficha" }: { initialTab?: PersonajeTab }) {
  const { state } = useTable();
  const [tab, setTab] = useState<PersonajeTab>(initialTab);
  const sheet = CHARACTERS[state.seatId];
  const player = seat(state.seatId);
  if (!sheet || !player) return null;

  return (
    <div className="personaje">
      <div className="personaje-head">
        <Disc seatId={state.seatId} size={56} />
        <div>
          <p className="title">{player.name}</p>
          <p className="label muted">
            {player.job} · nivel {player.level}
          </p>
        </div>
      </div>
      <div className="vitals">
        <Meter label="PV" value={sheet.hp} max={sheet.maxHp} tone="pv" />
        <Meter label="PM" value={sheet.mp} max={sheet.maxMp} tone="pm" />
      </div>
      <div className="vitals-row">
        <span className="defense-tile">
          <Defensa size={20} />
          <span className="numeral">{sheet.defense}</span>
          <span className="caption">Defensa</span>
        </span>
        {sheet.inspiration ? (
          <span className="inspiration-token">
            <Inspiracion size={20} />
            <span className="label">Inspiración</span>
          </span>
        ) : null}
        <span className="caption xp">
          {sheet.xp}/{sheet.nextXp} PX
        </span>
      </div>

      <div className="segmented" role="tablist" aria-label="Secciones del personaje">
        {TABS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            id={`tab-${option.id}`}
            aria-selected={tab === option.id}
            aria-controls={`panel-${option.id}`}
            className={tab === option.id ? "is-active" : undefined}
            onClick={() => setTab(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tab-panel">
        {tab === "ficha" ? <Ficha sheet={sheet} /> : tab === "grimorio" ? <GrimorioList sheet={sheet} /> : <BolsoList sheet={sheet} />}
      </div>
    </div>
  );
}

function Ficha({ sheet }: { sheet: Character }) {
  const { open } = useTable();
  return (
    <>
      <p className="caption">Tocá una característica para ver qué hace.</p>
      <div className="stat-tiles">
        {STAT_ORDER.map((stat) => (
          <button key={stat} type="button" className="stat-tile" onClick={() => open({ kind: "stat", stat })} aria-label={`${STAT_NAMES[stat]} ${signed(sheet.stats[stat])}. Ver detalle`}>
            <span className="numeral numeral-lg">{signed(sheet.stats[stat])}</span>
            <span className="abbr">{stat}</span>
          </button>
        ))}
      </div>
      <section className="section">
        <h3 className="heading">Habilidades</h3>
        <ul className="chips">
          {sheet.skills.map((skill) => (
            <li key={skill} className="chip">
              {skill}
            </li>
          ))}
        </ul>
      </section>
      <section className="section">
        <h3 className="heading">Estados</h3>
        {sheet.conditions.length ? (
          <ul className="rows">
            {sheet.conditions.map((condition) => (
              <li key={condition.name} className="row">
                <span className="label">{condition.name}</span>
                <span className="body muted">{condition.effect}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="body muted">Nada te afecta ahora.</p>
        )}
      </section>
    </>
  );
}

export function giftState(gift: Gift, sheet: Character) {
  if (gift.level) return { usable: false, note: `Bloqueado hasta nivel ${gift.level}` };
  if (gift.cost > sheet.mp) return { usable: false, note: `Te faltan ${gift.cost - sheet.mp} PM` };
  return { usable: true, note: "Disponible" };
}

function GrimorioList({ sheet }: { sheet: Character }) {
  const learned = sheet.gifts.filter((gift) => !gift.level);
  const upcoming = sheet.gifts.filter((gift) => gift.level);
  const [showUpcoming, setShowUpcoming] = useState(false);
  return (
    <>
      <p className="caption tab-intro">
        <Grimorio size={18} /> Tenés {sheet.mp} PM. Tocá un don para ver qué hace.
      </p>
      <ul className="rows">
        {learned.map((gift) => (
          <GiftRow key={gift.id} gift={gift} sheet={sheet} />
        ))}
      </ul>
      <section className="section">
        <button type="button" className="disclosure" aria-expanded={showUpcoming} onClick={() => setShowUpcoming(!showUpcoming)}>
          <span className="heading">Próximos dones</span>
          <span className="caption">{upcoming.length} · desde nivel 4</span>
          <ChevronRight size={20} strokeLinecap="square" className="disclosure-chevron" aria-hidden />
        </button>
        {showUpcoming ? (
          <ul className="rows">
            {upcoming.map((gift) => (
              <GiftRow key={gift.id} gift={gift} sheet={sheet} />
            ))}
          </ul>
        ) : null}
      </section>
    </>
  );
}

function GiftRow({ gift, sheet }: { gift: Gift; sheet: Character }) {
  const { open } = useTable();
  const status = giftState(gift, sheet);
  return (
    <li>
      <button type="button" className={`row row-button${status.usable ? "" : " is-unavailable"}`} onClick={() => open({ kind: "gift", giftId: gift.id })}>
        <span className="row-top">
          <span className="heading">{gift.name}</span>
          <span className="chip chip-pm">{gift.cost} PM</span>
        </span>
        <span className="body muted clamp-2">{gift.summary}</span>
        {status.usable ? null : (
          <span className="caption row-note">
            {gift.level ? <Lock size={14} strokeLinecap="square" aria-hidden /> : null} {status.note}
          </span>
        )}
      </button>
    </li>
  );
}

const EQUIPPED: Item["kind"][] = ["arma", "armadura"];

function BolsoList({ sheet }: { sheet: Character }) {
  const groups: { title: string; items: Item[] }[] = [
    { title: "Equipado", items: sheet.items.filter((item) => EQUIPPED.includes(item.kind)) },
    { title: "Consumibles", items: sheet.items.filter((item) => item.kind === "consumible") },
    { title: "Herramientas", items: sheet.items.filter((item) => item.kind === "herramienta") },
    { title: "Pistas", items: sheet.items.filter((item) => item.kind === "historia") },
  ];
  return (
    <>
      {groups
        .filter((group) => group.items.length)
        .map((group) => (
          <section key={group.title} className="section">
            <h3 className="heading">{group.title}</h3>
            <ul className="rows">
              {group.items.map((item) => (
                <ItemRow key={item.id} item={item} />
              ))}
            </ul>
          </section>
        ))}
      <p className="ledger-line">
        <Bolso size={20} />
        <span className="numeral">{sheet.coins}</span>
        <span className="label">monedas</span>
      </p>
    </>
  );
}

function ItemRow({ item }: { item: Item }) {
  const { open, dispatch, reset } = useTable();
  return (
    <li className="item-row">
      <button type="button" className="row row-button" onClick={() => open({ kind: "item", itemId: item.id })}>
        <span className="row-top">
          <span className="heading">{item.name}</span>
          {item.count && item.count > 1 ? <span className="numeral count">×{item.count}</span> : null}
        </span>
        <span className="body muted">{item.detail}</span>
      </button>
      {item.use ? (
        <button
          type="button"
          className="secondary small"
          onClick={() => {
            dispatch({ type: "draft", text: item.use });
            reset();
          }}
        >
          Usar
        </button>
      ) : null}
    </li>
  );
}
