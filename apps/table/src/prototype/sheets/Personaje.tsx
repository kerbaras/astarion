import { useState } from "react";
import { CHARACTERS } from "../data/characters";
import { seat, STAT_HELP, STAT_NAMES, STAT_ORDER, TRAINED_BONUS } from "../data/party";
import type { Character, Gift, Item, StatId } from "../data/types";
import { useTable } from "../state/context";
import type { PersonajeTab } from "../state/table";
import { Disc } from "../ui/Disc";
import { EmptyBolso } from "../ui/EmptyArt";
import { Icon, type IconName } from "../../design/Icon";
import { Meter } from "../ui/Meter";

export const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : "0");

const TABS: { id: PersonajeTab; label: string }[] = [
  { id: "ficha", label: "Ficha" },
  { id: "grimorio", label: "Grimorio" },
  { id: "bolso", label: "Bolso" },
];

/** The sheet header: disc, name and job. */
export function PersonajeHead({ seatId }: { seatId: string }) {
  const player = seat(seatId);
  return {
    lead: <Disc id={seatId} large />,
    head: (
      <>
        <h2 className="a-title">{player?.name}</h2>
        <p className="a-caption">
          {player?.job} · nivel {player?.level}
        </p>
      </>
    ),
  };
}

/** Personaje: vitals on top, then Ficha, Grimorio and Bolso. Nothing here rolls; «Usar» drafts a line for the table. */
export function Personaje() {
  const { state, dispatch } = useTable();
  const sheet = CHARACTERS[state.seatId];
  const { tab } = state;
  if (!sheet) return null;

  return (
    <div className="personaje">
      <div className="vitals">
        <Meter label="PV" value={sheet.hp} max={sheet.maxHp} />
        <Meter label="PM" value={sheet.mp} max={sheet.maxMp} />
      </div>
      <p className="vitals-row">
        <span className="vital">
          <Icon name="shield" size="sm" />
          Defensa <b>{sheet.defense}</b>
        </span>
        {state.inspiration ? (
          <span className="vital">
            <Icon name="flame" size="sm" />
            Inspiración
          </span>
        ) : null}
        <span className="vital t-muted">
          {sheet.xp}/{sheet.nextXp} PX
        </span>
      </p>

      <div className="a-tabs" role="tablist" aria-label="Secciones del personaje">
        {TABS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            id={`tab-${option.id}`}
            className="a-tab"
            aria-selected={tab === option.id}
            aria-controls={`panel-${option.id}`}
            onClick={() => dispatch({ type: "tab", tab: option.id })}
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
  const [stat, setStat] = useState<StatId | null>(null);
  return (
    <>
      <div className="a-stats">
        {STAT_ORDER.map((id) => (
          <button key={id} type="button" className="a-stat" aria-pressed={stat === id} onClick={() => setStat(stat === id ? null : id)}>
            <span className="a-stat__value">{signed(sheet.stats[id])}</span>
            <span className="a-stat__label">{STAT_NAMES[id]}</span>
          </button>
        ))}
      </div>
      {stat ? (
        <section className="stat-skills" aria-label={`Habilidades de ${STAT_NAMES[stat]}`}>
          <p className="a-caption">{STAT_HELP[stat]}</p>
          <ul className="a-list">
            {sheet.skills
              .filter((skill) => skill.stat === stat)
              .map((skill) => (
                <li key={skill.name} className="a-row">
                  <span className="a-row__text">
                    <span className="a-row__title">{skill.name}</span>
                    <span className="a-row__note">{skill.trained ? "Entrenada" : STAT_NAMES[stat]}</span>
                  </span>
                  <span className="a-row__mod">{signed(sheet.stats[stat] + (skill.trained ? TRAINED_BONUS : 0))}</span>
                </li>
              ))}
          </ul>
        </section>
      ) : (
        <p className="a-caption stat-hint">Tocá una característica para ver sus habilidades.</p>
      )}
      <h3 className="a-section">Estados</h3>
      {sheet.conditions.length ? (
        <ul className="a-list">
          {sheet.conditions.map((condition) => (
            <li key={condition.name} className="a-row">
              <Icon name="moon" />
              <span className="a-row__text">
                <span className="a-row__title">{condition.name}</span>
                <span className="a-row__note">{condition.effect}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="t-body t-muted">Nada te afecta ahora.</p>
      )}
    </>
  );
}

export function giftState(gift: Gift, sheet: Character) {
  if (gift.level) return { usable: false, note: `Desde nivel ${gift.level}` };
  if (gift.cost > sheet.mp) return { usable: false, note: `Te faltan ${gift.cost - sheet.mp} PM` };
  return { usable: true, note: "Disponible" };
}

function GrimorioList({ sheet }: { sheet: Character }) {
  const learned = sheet.gifts.filter((gift) => !gift.level);
  const upcoming = sheet.gifts.filter((gift) => gift.level);
  return (
    <>
      <p className="a-caption tab-intro">Tenés {sheet.mp} PM. Tocá un don para ver qué hace.</p>
      <ul className="a-list">
        {learned.map((gift) => (
          <GiftRow key={gift.id} gift={gift} sheet={sheet} />
        ))}
      </ul>
      {upcoming.length ? (
        <>
          <h3 className="a-section">Próximos dones</h3>
          <ul className="a-list">
            {upcoming.map((gift) => (
              <GiftRow key={gift.id} gift={gift} sheet={sheet} />
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function GiftRow({ gift, sheet }: { gift: Gift; sheet: Character }) {
  const { open } = useTable();
  const status = giftState(gift, sheet);
  return (
    <li>
      <button type="button" className={`a-row row-button${status.usable ? "" : " is-short"}`} onClick={(event) => open({ kind: "gift", giftId: gift.id }, event.currentTarget)}>
        <Icon name="grimoire" />
        <span className="a-row__text">
          <span className="a-row__title">{gift.name}</span>
          <span className="a-row__note">{status.usable ? gift.summary : status.note}</span>
        </span>
        <span className="a-row__cost">{gift.cost} PM</span>
      </button>
    </li>
  );
}

const GROUPS: { title: string; kinds: Item["kind"][]; icon: IconName }[] = [
  { title: "Equipado", kinds: ["arma", "armadura"], icon: "sword" },
  { title: "Consumibles", kinds: ["consumible"], icon: "pouch" },
  { title: "Herramientas", kinds: ["herramienta"], icon: "pouch" },
  { title: "Pistas", kinds: ["historia"], icon: "map" },
];

function BolsoList({ sheet }: { sheet: Character }) {
  if (!sheet.items.length) {
    return (
      <div className="empty">
        <EmptyBolso />
        <p className="t-body t-muted">El bolso está vacío.</p>
      </div>
    );
  }
  return (
    <>
      {GROUPS.map((group) => {
        const items = sheet.items.filter((item) => group.kinds.includes(item.kind));
        if (!items.length) return null;
        return (
          <section key={group.title}>
            <h3 className="a-section">{group.title}</h3>
            <ul className="a-list">
              {items.map((item) => (
                <ItemRow key={item.id} item={item} icon={item.kind === "armadura" ? "shield" : group.icon} />
              ))}
            </ul>
          </section>
        );
      })}
      <p className="coins">
        <Icon name="pouch" size="sm" />
        <b>{sheet.coins}</b> monedas
      </p>
    </>
  );
}

function ItemRow({ item, icon }: { item: Item; icon: IconName }) {
  const { open, dispatch, reset } = useTable();
  return (
    <li className="a-row item-row">
      <button type="button" className="row-button item-open" onClick={(event) => open({ kind: "item", itemId: item.id }, event.currentTarget)}>
        <Icon name={icon} />
        <span className="a-row__text">
          <span className="a-row__title">
            {item.name}
            {item.count && item.count > 1 ? ` ×${item.count}` : ""}
          </span>
          <span className="a-row__note">{item.detail}</span>
        </span>
      </button>
      {item.use ? (
        <button
          type="button"
          className="a-btn a-btn--secondary a-btn--sm"
          onClick={() => {
            dispatch({ type: "draft", text: item.use });
            reset({ kind: "escribir" });
          }}
        >
          Usar
        </button>
      ) : null}
    </li>
  );
}
