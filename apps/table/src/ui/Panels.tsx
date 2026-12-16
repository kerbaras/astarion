import { Coins, FlaskConical, Lock, Map as MapIcon, Shield, Sword } from "lucide-react";
import type { Handout, Seat, Sheet } from "../protocol/table";
import { STAT_IDS } from "../protocol/table";
import { signed } from "../dice/dice";
import { Meter } from "./Vitals";
import { STAT_NAMES, seatHue } from "./seats";

export function SheetPanel({ sheet, party, seats }: { sheet: Sheet; party: Sheet[]; seats: Seat[] }) {
  return (
    <div className="panel-body">
      <section>
        <h2 className="section-label">Atributos</h2>
        <div className="stats">
          {STAT_IDS.map((stat) => (
            <div key={stat} className="stat">
              <span className="stat-value">{signed(sheet.stats[stat])}</span>
              <span className="stat-id">{stat}</span>
              <span className="stat-name">{STAT_NAMES[stat]}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="facts">
        <div><span>Defensa</span><strong>{sheet.defense ?? "—"}</strong></div>
        <div><span>Nivel</span><strong>{sheet.level}</strong></div>
        <div><span>Experiencia</span><strong>{sheet.xp} PX</strong></div>
      </section>
      <section>
        <h2 className="section-label">Competencias</h2>
        <ul className="chips">
          {sheet.skills.map((skill) => <li key={skill.id}>{skill.label}</li>)}
        </ul>
      </section>
      {sheet.conditions.length > 0 && (
        <section>
          <h2 className="section-label">Estados</h2>
          <ul className="chips danger">{sheet.conditions.map((condition) => <li key={condition}>{condition}</li>)}</ul>
        </section>
      )}
      <section>
        <h2 className="section-label">Grupo</h2>
        <ul className="party">
          {party.map((member) => (
            <li key={member.id} style={{ "--hue": seatHue(seats, member.id) } as React.CSSProperties}>
              <span className="avatar" aria-hidden>{member.name.charAt(0)}</span>
              <span className="party-name"><strong>{member.name}</strong><span>{member.job}</span></span>
              <Meter kind="hp" value={member.hp} max={member.maxHp} compact />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function GrimoirePanel({ sheet }: { sheet: Sheet }) {
  const learned = sheet.abilities.filter(({ learned }) => learned);
  const tiers = [...new Set(sheet.abilities.filter(({ learned }) => !learned).map(({ tier }) => tier))].sort((a, b) => a - b);
  return (
    <div className="panel-body">
      <section>
        <h2 className="section-label">Dones aprendidos</h2>
        <div className="mana-line">
          <Meter kind="mp" value={sheet.mp} max={sheet.maxMp} />
        </div>
        {learned.map((ability) => (
          <article key={ability.id} className="ability">
            <header>
              <h3>{ability.name}</h3>
              <span className={`cost${ability.cost > sheet.mp ? " short" : ""}`}>{ability.cost} PM</span>
            </header>
            <p>{ability.summary}</p>
          </article>
        ))}
      </section>
      {tiers.map((tier) => (
        <section key={tier}>
          <h2 className="section-label">Nivel {tier} · elegís uno</h2>
          {sheet.abilities.filter((ability) => !ability.learned && ability.tier === tier).map((ability) => (
            <article key={ability.id} className="ability locked">
              <header>
                <h3><Lock size={13} /> {ability.name}</h3>
                <span className="cost">{ability.cost} PM</span>
              </header>
              <p>{ability.summary}</p>
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}

export function PackPanel({ sheet }: { sheet: Sheet }) {
  const { weapons, armor, consumables, coins } = sheet.inventory;
  return (
    <div className="panel-body">
      <section>
        <h2 className="section-label">Equipo</h2>
        <ul className="items">
          {weapons.map((item, index) => (
            <li key={`${item.id}-${index}`}>
              <span className="item-icon"><Sword size={18} /></span>
              <span className="item-text"><strong>{item.name}</strong><span>{item.detail}</span></span>
              {item.equipped && <span className="badge">En mano</span>}
            </li>
          ))}
          {armor.map((item) => (
            <li key={item.id}>
              <span className="item-icon"><Shield size={18} /></span>
              <span className="item-text"><strong>{item.name}</strong><span>{item.detail}</span></span>
              {item.equipped && <span className="badge">Puesta</span>}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="section-label">Consumibles</h2>
        <ul className="items">
          {consumables.map((item) => (
            <li key={item.id} className={item.count === 0 ? "spent" : undefined}>
              <span className={`item-icon potion-${item.id}`}><FlaskConical size={18} /></span>
              <span className="item-text"><strong>{item.name}</strong><span>{item.detail}</span></span>
              <span className="count">× {item.count}</span>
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
      <h2 className="section-label">Mapas y recursos</h2>
      <div className="gallery">
        {[...handouts].reverse().map((handout) => (
          <button key={handout.id} type="button" className="gallery-item" onClick={() => onOpen(handout)}>
            <img src={handout.src} alt={handout.title} loading="lazy" />
            <span><strong>{handout.title}</strong>{handout.kind === "map" ? "Mapa" : "Imagen"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
