import type { ReactNode } from "react";
import { SEATS } from "../data/party";
import { Engraving } from "../ui/Engraving";
import { Icon, ICONS } from "../../design/Icon";
import { Meter } from "../ui/Meter";
import { Disc } from "../ui/Disc";
import { PLATE_IDS, Plate } from "../ui/Plate";
import { Ribbon } from "../../design/Ribbon";
import { Wordmark } from "../../design/Wordmark";

const COLORS: [string, string][] = [
  ["ground", "Fondo y lector"],
  ["surface", "Hojas, dock, tarjetas"],
  ["surface-2", "Presionado, campos, pistas"],
  ["rule", "Filetes"],
  ["rule-strong", "Bordes de controles"],
  ["ink", "Texto e iconos"],
  ["ink-2", "Texto secundario"],
  ["ink-3", "Notas y deshabilitado"],
  ["now", "Dónde está la historia: hablar, tu turno, la cinta, el botón primario"],
  ["narrator", "Solo Ciro"],
  ["dice", "Solo dados"],
  ["magic", "PM y costos de dones"],
];

const TYPE: [string, string, string][] = [
  ["a-display", "Fraunces 34 · 600", "Las Campanas de Sal"],
  ["a-title", "Fraunces 24 · 600", "Bajo el muelle"],
  ["t-story", "Literata 19 · 400", "La marea dejó un pasillo de piedra negra que huele a sal vieja."],
  ["t-strong", "Atkinson 16 · 700", "Tirá Percepción"],
  ["t-body", "Atkinson 16 · 400", "Me quedo atrás, en la sombra, y escucho."],
  ["a-label", "Atkinson 14 · 700", "Mantené para hablar"],
  ["a-caption", "Atkinson 13 · 400 · el piso", "Escena 4 · hace 12 min"],
  ["t-num", "Atkinson 24 · 700 · tabulares", "+3 · 16 · 18/24"],
];

const DO_DONT: [string, string][] = [
  ["Un color por trabajo: now marca dónde está la historia.", "Usar now para decorar o para errores."],
  ["Elevación = un paso de superficie y un filete.", "Sombras, brillos, blur, vidrio o degradés."],
  ["La historia sin caja, a 19, con aire.", "Burbujas de chat y tarjetas para cada línea."],
  ["Resultado con palabra: «Logra», «Falla», «Crítico».", "Rojo o verde para decirlo."],
  ["Una cinta por pantalla.", "Cintas como adorno o en cada tarjeta."],
  ["Dados cuando Ciro los pide.", "Una pestaña de dados siempre a la vista."],
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="guia-section">
      <h2 className="a-title">{title}</h2>
      {children}
    </section>
  );
}

/** The design language reference, rendered with the same tokens and components it describes. */
export function Guia() {
  return (
    <main className="a-root guia">
      <header className="a-topbar">
        <span className="a-topbar__text">
          <span className="a-topbar__title">Guía de diseño · «La Cinta»</span>
        </span>
        <a className="a-iconbtn" href="#/" aria-label="Volver al prototipo">
          <Icon name="close" />
        </a>
      </header>
      <div className="guia-body">
        <Wordmark height={56} />
        <p className="t-story">
          Un libro de aventuras impreso, releído por un diseñador de señalética. Planos lisos, bordes firmes, cada color con un solo trabajo y una forma que se
          repite: la cinta que marca dónde está la historia.
        </p>

        <Section title="Color">
          <ul className="swatches">
            {COLORS.map(([name, use]) => (
              <li key={name} className="a-row a-row--compact">
                <span className="swatch" style={{ background: `var(--${name})` }} />
                <span className="a-row__text">
                  <span className="a-row__title">{name}</span>
                  <span className="a-row__note">{use}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="a-caption">Los colores de asiento solo van en discos y en la barra junto a la línea de cada jugador.</p>
          <ul className="disc-row">
            {SEATS.map((player) => (
              <li key={player.id}>
                <Disc id={player.id} />
              </li>
            ))}
            <li>
              <Disc id="ahogado-1" />
            </li>
            <li>
              <Disc id="tomas" spent />
            </li>
          </ul>
        </Section>

        <Section title="Tipografía">
          <ul className="type-specimens">
            {TYPE.map(([role, spec, sample]) => (
              <li key={role}>
                <span className="a-caption">{spec}</span>
                <span className={role}>{sample}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="La cinta">
          <div className="ribbons">
            <Ribbon size="lg" />
            <Ribbon size="long" />
            <Ribbon />
            <Ribbon size="short" />
          </div>
          <p className="a-caption">La única marca. Una por pantalla, sobre lo que pasa ahora.</p>
        </Section>

        <Section title="Iconos">
          <ul className="icon-grid">
            {ICONS.map((icon) => (
              <li key={icon.name}>
                <Icon name={icon.name} />
                <span className="a-caption">{icon.label}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Componentes">
          <div className="component-stack">
            <button type="button" className="a-btn a-btn--primary a-btn--block">
              Sentarme
            </button>
            <button type="button" className="a-btn a-btn--secondary a-btn--block">
              Ya tiré
            </button>
            <button type="button" className="a-btn a-btn--tertiary">
              Reintentar
            </button>
            <p className="chip-row">
              <span className="a-chip a-chip--now">Te toca</span>
              <span className="a-chip a-chip--narrator">Ciro</span>
              <span className="a-chip a-chip--dice">d20</span>
              <span className="a-chip">Envenenada</span>
            </p>
            <Meter label="PV" value={18} max={24} />
            <Meter label="PV" value={5} max={20} />
            <Meter label="PM" value={4} max={8} />
            <div className="a-line a-seat-2">
              <p className="a-line__who">Tomás</p>
              <p className="a-line__text">Me acerco a la primera marca y la toco.</p>
            </div>
            <div className="a-roll">
              <Icon name="d20" size="sm" />
              <div className="a-roll__what">
                Brenna · Percepción<span className="a-roll__maths">d20 14 + 2 · necesitás 13</span>
              </div>
              <span className="a-roll__total">16</span>
              <span className="a-roll__outcome">Logra</span>
            </div>
            <p className="a-narration a-narration--speaking">
              <span className="a-narration__now">La frase que Ciro está leyendo va subrayada.</span> El texto nunca se apaga.
            </p>
            <p className="a-note">Mesa: Kael volvió a la mesa.</p>
          </div>
        </Section>

        <Section title="Arte">
          <div className="plate-grid">
            {PLATE_IDS.map((plate) => (
              <Plate key={plate} id={plate} />
            ))}
          </div>
          <p className="a-caption">Láminas de escena: 16:6, planos en los cuatro verdes y una sola luz en ink. Nunca detrás del texto, nunca animadas.</p>
          <div className="plate-grid is-paper">
            <Engraving id="muelle" />
            <Engraving id="sello" />
          </div>
          <p className="a-caption">Lo impreso que encuentra la mesa: grabado a línea en paper-ink sobre paper.</p>
        </Section>

        <Section title="Sí y no">
          <ul className="do-dont">
            {DO_DONT.map(([yes, no]) => (
              <li key={yes}>
                <p className="t-body">
                  <Icon name="check" size="sm" /> {yes}
                </p>
                <p className="t-body t-muted">
                  <Icon name="close" size="sm" /> {no}
                </p>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Voz">
          <p className="t-body">Voseo rioplatense, corto, cálido, concreto. Decí qué hacer, no qué pasó en el sistema.</p>
          <p className="chip-row">
            {["Mantené para hablar", "Te toca", "Ciro está narrando", "Tirá Percepción", "Volver al presente"].map((copy) => (
              <span key={copy} className="a-chip">
                {copy}
              </span>
            ))}
          </p>
        </Section>
      </div>
    </main>
  );
}
