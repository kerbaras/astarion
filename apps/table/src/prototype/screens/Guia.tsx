import { ChevronLeft } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { SEATS } from "../data/party";
import type { PlateId } from "../data/types";
import { Disc } from "../ui/Disc";
import { Bolso, Ciro, D20, Defensa, Grimorio, Inspiracion, Mana, Vida } from "../ui/Glyphs";
import { Meter } from "../ui/Meter";
import { Plate } from "../ui/Plate";
import { Ribbon } from "../ui/Ribbon";
import { Wordmark } from "../ui/Wordmark";

const COLORS: [string, string, string, string][] = [
  ["ground", "#121614", "Fondo, lector", "—"],
  ["surface", "#1B211E", "Hojas, dock, tarjetas", "—"],
  ["surface-2", "#242C28", "Presionado, seleccionado, campos", "—"],
  ["rule", "#3A4741", "Filetes decorativos", "1.9"],
  ["rule-strong", "#6B7871", "Bordes de controles, pistas de medidores", "3.95"],
  ["bone", "#EDE6D6", "Texto principal, historia", "14.7"],
  ["bone-2", "#B8B1A2", "Texto secundario", "8.6"],
  ["bone-3", "#8C877B", "Notas, nunca sobre surface-2", "5.1"],
  ["ember", "#E8613A", "La única acción en vivo: PTT, tu turno, cinta, PV grave", "5.4"],
  ["verdigris", "#5DB89F", "Ciro y narración, éxito", "7.7"],
  ["ochre", "#E0AE4C", "Dados, Inspiración, monedas (≥16px)", "9.0"],
  ["tide", "#7EA6E0", "PM y Grimorio", "7.3"],
];

const TYPE: [string, string, string][] = [
  ["display", "Fraunces 34/38 · 600", "Las Campanas de Sal"],
  ["title", "Fraunces 24/30 · 600", "Bajo el muelle"],
  ["story", "Literata 19/30 · 400", "La marea dejó un pasillo de piedra negra que huele a sal vieja."],
  ["heading", "Atkinson 18/24 · 700", "Lo que buscan"],
  ["body", "Atkinson 16/24 · 400", "Me quedo atrás, en la sombra, y escucho."],
  ["label", "Atkinson 14/20 · 600", "Mantené para hablar"],
  ["caption", "Atkinson 13/18 · 400 · piso", "Escena 4 · hace 12 min"],
];

const GLYPHS: [string, ReactNode][] = [
  ["d20", <D20 key="d20" />],
  ["Inspiración", <Inspiracion key="i" />],
  ["PV", <Vida key="pv" />],
  ["PM", <Mana key="pm" />],
  ["Defensa", <Defensa key="d" />],
  ["Grimorio", <Grimorio key="g" />],
  ["Bolso", <Bolso key="b" />],
  ["Ciro", <Ciro key="c" />],
];

const DO_DONT: [string, string][] = [
  ["Un solo acento por pantalla: ember marca lo que pasa ahora.", "Dorado en títulos, links, bordes y botones a la vez."],
  ["Elevación = un paso de superficie + filete de 1px.", "Sombras, brillos, blur o vidrio para «dar profundidad»."],
  ["La historia sin caja, a 19/30, con aire.", "Burbujas de chat y tarjetas para cada línea."],
  ["Estado con palabra + glifo: «Éxito», «Grave».", "Solo un color rojo o verde para decirlo."],
  ["Una línea de contexto sobre el dock.", "Seis bandas apiladas en el borde del pulgar."],
  ["Dados cuando Ciro los pide.", "Una pestaña de dados siempre a la vista."],
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="guia-section">
      <h2 className="title">{title}</h2>
      {children}
    </section>
  );
}

/** The design language reference, rendered with the same tokens and components it describes. */
export function Guia() {
  return (
    <main className="guia">
      <header className="guia-bar">
        <a className="icon-button" href="#/" aria-label="Volver al prototipo">
          <ChevronLeft size={24} strokeLinecap="square" />
        </a>
        <span className="label">Guía de diseño · «La Cinta»</span>
      </header>
      <div className="guia-body">
        <Wordmark size="lg" />
        <p className="story">
          Un libro de aventuras impreso, releído por un diseñador de señalética. Planos lisos, bordes firmes, un solo acento y una forma que se repite: la cinta
          que marca dónde está la historia.
        </p>

        <Section title="Color · Noche">
          <ul className="swatches">
            {COLORS.map(([name, hex, use, contrast]) => (
              <li key={name} className="swatch">
                <span className="swatch-chip" style={{ background: hex }} />
                <span className="label">{name}</span>
                <span className="caption numeral-inline">
                  {hex} · {contrast}
                </span>
                <span className="caption">{use}</span>
              </li>
            ))}
          </ul>
          <p className="caption">Contraste contra ground. Los colores de asiento solo van en filetes y discos, nunca en texto.</p>
          <ul className="seat-hues">
            {SEATS.map((player) => (
              <li key={player.id}>
                <Disc seatId={player.id} size={36} />
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Tipografía">
          <ul className="type-specimens">
            {TYPE.map(([role, spec, sample]) => (
              <li key={role}>
                <span className="caption">
                  {role} · {spec}
                </span>
                <span className={role}>{sample}</span>
              </li>
            ))}
            <li>
              <span className="caption">numeral · Atkinson tabular · 700</span>
              <span className="numeral numeral-lg">18/24 · +3 · 14</span>
            </li>
          </ul>
        </Section>

        <Section title="Forma">
          <div className="shape-row">
            <span className="shape-sample" style={{ "--r": "0" } as CSSProperties}>0</span>
            <span className="shape-sample" style={{ "--r": "6px" } as CSSProperties}>6</span>
            <span className="shape-sample" style={{ "--r": "12px" } as CSSProperties}>12</span>
            <span className="shape-sample" style={{ "--r": "24px 24px 0 0" } as CSSProperties}>24</span>
            <span className="shape-sample" style={{ "--r": "999px" } as CSSProperties}>∞</span>
          </div>
          <p className="caption">Radios: lector y láminas 0 · chips 6 · tarjetas y botones 12 · hojas 24 arriba · PTT y discos llenos. Espacio en pasos de 4.</p>
          <div className="ribbons">
            <Ribbon height={48} />
            <Ribbon height={32} tone="verdigris" />
            <Ribbon height={24} tone="bone" />
          </div>
        </Section>

        <Section title="Glifos">
          <ul className="glyph-grid">
            {GLYPHS.map(([name, glyph]) => (
              <li key={name}>
                {glyph}
                <span className="caption">{name}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Componentes">
          <div className="component-stack">
            <button type="button" className="primary wide">Primario: Sentarme</button>
            <button type="button" className="secondary wide">Secundario: Seguí leyendo</button>
            <button type="button" className="tertiary">Terciario: Pasar turno</button>
            <Meter label="PV" value={18} max={24} tone="pv" />
            <Meter label="PV" value={6} max={20} tone="pv" />
            <Meter label="PM" value={4} max={8} tone="pm" />
            <figure className="player-line" style={{ "--hue": SEATS[1].hue } as CSSProperties}>
              <figcaption className="label player-name">Tomás</figcaption>
              <blockquote className="body">Me acerco a la primera marca y la toco.</blockquote>
            </figure>
            <div className="roll-ledger">
              <D20 size={20} className="roll-glyph" />
              <span className="label">Brenna · Percepción</span>
              <span className="numeral ledger-math">d20 14 + 2 = 16 vs CD 13</span>
              <span className="result is-success">Éxito</span>
            </div>
            <p className="story is-reading">La frase que Ciro está leyendo lleva una barra verdigris. El texto nunca se apaga.</p>
          </div>
        </Section>

        <Section title="Láminas">
          <div className="plate-grid">
            {(["faro", "pilotes", "sello", "campana"] as PlateId[]).map((plate) => (
              <Plate key={plate} id={plate} />
            ))}
          </div>
          <p className="caption">Dos tonos planos sobre ground, 3:2, sin pinceladas ni viñetas.</p>
        </Section>

        <Section title="Sí y no">
          <ul className="do-dont">
            {DO_DONT.map(([yes, no]) => (
              <li key={yes}>
                <p className="body">
                  <span className="label is-ok">Sí</span> {yes}
                </p>
                <p className="body muted">
                  <span className="label is-no">No</span> {no}
                </p>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Voz">
          <p className="body">Voseo rioplatense, corto, cálido, concreto. Decí qué hacer, no qué pasó en el sistema.</p>
          <ul className="chips">
            {["Mantené para hablar", "Soltá para enviar", "Te toca", "Ciro está narrando", "Pasar turno", "Seguí leyendo"].map((copy) => (
              <li key={copy} className="chip">
                {copy}
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </main>
  );
}
