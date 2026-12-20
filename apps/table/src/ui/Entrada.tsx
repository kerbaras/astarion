import type { ReactNode } from "react";
import { Avatar, Label, ListRow, NarratorMark, Radio } from "../design/astarion";

/** Entrada: the wordmark and the table code, the big line, Ciro, what to choose, and the way in at the bottom. */
export function Entrada({ code, title, lead, children, foot, busy, onSubmit }: {
  code: string; title: string; lead?: string; children?: ReactNode; foot?: ReactNode; busy?: boolean;
  onSubmit?: () => void;
}) {
  const body = (
    <>
      <div className="entrada-body">
        <header className="entrada-top">
          <span className="entrada-wordmark">Astarion</span>
          <Label>{code}</Label>
        </header>
        <h1 className="entrada-display">{title}</h1>
        {lead && <p className="entrada-lead">{lead}</p>}
        {children}
      </div>
      {foot && <div className="entrada-foot">{foot}</div>}
    </>
  );
  return (
    <main className="as-root entrada">
      {onSubmit
        ? <form className="entrada-form" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>{body}</form>
        : <div className="entrada-form" aria-busy={busy}>{body}</div>}
    </main>
  );
}

/** Ciro on the entry: the narrator mark, his name and state, and the table's status at the end. */
export function EntradaCiro({ state, aside }: { state: string; aside?: ReactNode }) {
  return (
    <div className="entrada-ciro">
      <NarratorMark />
      <div className="entrada-ciro__text">
        <span className="entrada-ciro__name">Ciro</span>
        <Label>{state}</Label>
      </div>
      {aside && <div className="entrada-ciro__aside">{aside}</div>}
    </div>
  );
}

/** A choice on the entry: a seat disc, a name and a note, and the radio at the end. */
export function ChoiceRow({ checked, onSelect, letter, title, note, last }: {
  checked: boolean; onSelect: () => void; letter?: string; title: string; note?: string; last?: boolean;
}) {
  return (
    <ListRow className="choice-row" strong divider={!last} pressed={checked} onClick={onSelect}
      leading={letter && <Avatar initial={letter} size={36} />} title={title} meta={note} trailing={<Radio checked={checked} />} />
  );
}

/** A group of choices under its mono label. */
export function ChoiceGroup({ label, busy, children }: { label: string; busy?: boolean; children: ReactNode }) {
  return (
    <section className="entrada-group" aria-label={label} aria-busy={busy}>
      <Label as="h2">{label}</Label>
      <div className="entrada-rows">{children}</div>
    </section>
  );
}
