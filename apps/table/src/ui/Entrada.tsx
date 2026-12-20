import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import { NarratorMark } from "./people";

/** The entry screen: wordmark and table code, the big question, then what to choose, and the way in at the bottom. */
export function Entrada({ code, title, lead, children, foot, busy, onSubmit }: {
  code: string; title: string; lead?: string; children?: ReactNode; foot?: ReactNode; busy?: boolean;
  onSubmit?: () => void;
}) {
  const body = (
    <>
      <div className="entrada-body">
        <header className="entrada-top">
          <span className="entrada-wordmark">Astarion</span>
          <span className="m-label">{code}</span>
        </header>
        <h1 className="entrada-display">{title}</h1>
        {lead && <p className="entrada-lead">{lead}</p>}
        {children}
      </div>
      {foot && <div className="entrada-foot">{foot}</div>}
    </>
  );
  return (
    <main className="m-root entrada">
      {onSubmit
        ? <form className="entrada-form" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>{body}</form>
        : <div className="entrada-form" aria-busy={busy}>{body}</div>}
    </main>
  );
}

/** Ciro's line on the entry: who narrates, and what the table is. */
export function EntradaCiro({ state, aside }: { state: string; aside?: ReactNode }) {
  return (
    <div className="entrada-ciro">
      <NarratorMark speaking />
      <span className="m-row__text"><span className="entrada-ciro__name">Ciro</span><span className="m-label">{state}</span></span>
      {aside && <span className="m-label entrada-ciro__aside">{aside}</span>}
    </div>
  );
}

/** The primary way in: an ink pill with a knob, the action in words and three chevrons. */
export function KnobButton({ children, disabled, onClick, submit }: { children: ReactNode; disabled?: boolean; onClick?: () => void; submit?: boolean }) {
  return (
    <button type={submit ? "submit" : "button"} className="m-btn m-btn--knob" disabled={disabled} onClick={onClick}>
      <span className="m-btn__knob"><Icon name="arrow-right" /></span>
      <span>{children}</span>
      <span className="m-btn__chev" aria-hidden="true"><Icon name="chevron-right" /><Icon name="chevron-right" /><Icon name="chevron-right" /></span>
    </button>
  );
}

/** "Entrar sin llamada, solo texto": the quiet way in, straight to the chat. */
export function TextOnlyButton({ disabled, onClick, submit, children = "Entrar sin llamada, solo texto" }: {
  disabled?: boolean; onClick: () => void; submit?: boolean; children?: ReactNode;
}) {
  return (
    <button type={submit ? "submit" : "button"} className="m-btn m-btn--text entrada-text" disabled={disabled} onClick={onClick}>
      {children}<Icon name="chevron-right" />
    </button>
  );
}

/** A choice on the entry as a row: a disc, a name and a note, and the radio at the end. */
export function ChoiceRow({ name, value, checked, onChange, letter, title, note, aside }: {
  name: string; value: string; checked: boolean; onChange: () => void; letter?: string; title: string; note?: string; aside?: ReactNode;
}) {
  return (
    <label className="m-row choice-row">
      <input type="radio" className="visually-hidden" name={name} value={value} checked={checked} onChange={onChange} />
      {letter && <span className="m-disc" aria-hidden="true">{letter}</span>}
      <span className="m-row__text">
        <span className="m-row__title is-strong">{title}</span>
        {note && <span className="m-row__note">{note}</span>}
      </span>
      {aside}
      <span className={`m-radio${checked ? " m-radio--on" : ""}`} aria-hidden="true">{checked && <Icon name="check" />}</span>
    </label>
  );
}
