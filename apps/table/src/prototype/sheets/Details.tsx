import { CHARACTERS } from "../data/characters";
import { useTable } from "../state/context";
import { Engraving } from "../ui/Engraving";
import { giftState } from "./Personaje";

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="facts">
      {rows.map(([term, value]) => (
        <div key={term} className="a-row">
          <dt className="a-label">{term}</dt>
          <dd className="t-body">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** «Usar» never acts: it writes the line into Escribir for you to send. */
function DraftButton({ text, disabled, children }: { text: string; disabled?: boolean; children: string }) {
  const { dispatch, reset } = useTable();
  return (
    <button
      type="button"
      className="a-btn a-btn--primary a-btn--block"
      disabled={disabled}
      onClick={() => {
        dispatch({ type: "draft", text });
        reset({ kind: "escribir" });
      }}
    >
      {children}
    </button>
  );
}

export function GiftDetail({ giftId }: { giftId: string }) {
  const { state } = useTable();
  const sheet = CHARACTERS[state.seatId];
  const gift = sheet.gifts.find((candidate) => candidate.id === giftId);
  if (!gift) return null;
  const status = giftState(gift, sheet);
  return (
    <div className="detail">
      <p className="detail-meta">
        <span className="a-row__cost">{gift.cost} PM</span>
        <span className="a-label">{status.note}</span>
      </p>
      <p className="t-story">{gift.summary}</p>
      <Facts rows={[["Efecto", gift.effect], ["Alcance", gift.range], ["Duración", gift.duration], ["Cuándo conviene", gift.tip]]} />
    </div>
  );
}

export function GiftFooter({ giftId }: { giftId: string }) {
  const { state } = useTable();
  const sheet = CHARACTERS[state.seatId];
  const gift = sheet.gifts.find((candidate) => candidate.id === giftId);
  if (!gift) return null;
  const status = giftState(gift, sheet);
  return (
    <DraftButton text={`Uso ${gift.name} (${gift.cost} PM)`} disabled={!status.usable}>
      {status.usable ? "Usar" : status.note}
    </DraftButton>
  );
}

export function ItemDetail({ itemId }: { itemId: string }) {
  const { state } = useTable();
  const item = CHARACTERS[state.seatId].items.find((candidate) => candidate.id === itemId);
  if (!item) return null;
  return (
    <div className="detail">
      {item.art ? <Engraving id={item.art} /> : null}
      <p className="t-body">{item.detail}</p>
      {item.count ? <p className="a-label">Te quedan {item.count}</p> : null}
      {item.lore ? <p className="t-story">{item.lore}</p> : null}
    </div>
  );
}

export function ItemFooter({ itemId }: { itemId: string }) {
  const { state } = useTable();
  const item = CHARACTERS[state.seatId].items.find((candidate) => candidate.id === itemId);
  if (!item?.use) return null;
  return <DraftButton text={item.use}>Usar</DraftButton>;
}

export const giftTitle = (seatId: string, giftId: string) => CHARACTERS[seatId].gifts.find((gift) => gift.id === giftId)?.name ?? "Don";
export const itemTitle = (seatId: string, itemId: string) => CHARACTERS[seatId].items.find((item) => item.id === itemId)?.name ?? "Objeto";
