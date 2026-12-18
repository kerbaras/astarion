import { CHARACTERS } from "../data/characters";
import { STAT_HELP, STAT_NAMES } from "../data/party";
import type { StatId } from "../data/types";
import { useTable } from "../state/context";
import { statRequest } from "../state/table";
import { Plate } from "../ui/Plate";
import { giftState, signed } from "./Personaje";

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="facts">
      {rows.map(([term, value]) => (
        <div key={term}>
          <dt className="caption">{term}</dt>
          <dd className="body">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StatDetail({ stat }: { stat: StatId }) {
  const { state } = useTable();
  const value = CHARACTERS[state.seatId].stats[stat];
  return (
    <div className="detail">
      <p className="detail-hero">
        <span className="numeral numeral-xl">{signed(value)}</span>
        <span className="abbr">{stat}</span>
      </p>
      <p className="body">{STAT_HELP[stat]}</p>
      <Facts rows={[["Cuando tirás", `d20 ${signed(value)} contra la dificultad (CD) que pide Ciro`], ["Ventaja", "Tirás dos d20 y te quedás con el más alto"]]} />
    </div>
  );
}

export function StatFooter({ stat }: { stat: StatId }) {
  const { state, dispatch, reset } = useTable();
  return (
    <button
      type="button"
      className="primary wide"
      disabled={Boolean(state.request)}
      onClick={() => {
        dispatch({ type: "request", request: statRequest(state.seatId, stat) });
        reset({ kind: "dados" });
      }}
    >
      Tirar prueba de {STAT_NAMES[stat]}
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
        <span className="chip chip-pm">{gift.cost} PM</span>
        <span className={`label${status.usable ? " is-ok" : " muted"}`}>{status.note}</span>
      </p>
      <p className="story">{gift.summary}</p>
      <Facts rows={[["Efecto", gift.effect], ["Alcance", gift.range], ["Duración", gift.duration], ["Cuándo conviene", gift.tip]]} />
    </div>
  );
}

export function GiftFooter({ giftId }: { giftId: string }) {
  const { state, dispatch, reset } = useTable();
  const sheet = CHARACTERS[state.seatId];
  const gift = sheet.gifts.find((candidate) => candidate.id === giftId);
  if (!gift) return null;
  const status = giftState(gift, sheet);
  return (
    <button
      type="button"
      className="primary wide"
      disabled={!status.usable}
      onClick={() => {
        dispatch({ type: "draft", text: `Uso ${gift.name} (${gift.cost} PM)` });
        reset();
      }}
    >
      {status.usable ? "Usar: pasalo a la mesa" : status.note}
    </button>
  );
}

export function ItemDetail({ itemId }: { itemId: string }) {
  const { state } = useTable();
  const item = CHARACTERS[state.seatId].items.find((candidate) => candidate.id === itemId);
  if (!item) return null;
  return (
    <div className="detail">
      {item.plate ? <Plate id={item.plate} className="detail-plate" /> : null}
      <p className="body">{item.detail}</p>
      {item.count ? <p className="label muted">Te quedan {item.count}</p> : null}
      {item.lore ? <p className="story">{item.lore}</p> : null}
    </div>
  );
}

export function ItemFooter({ itemId }: { itemId: string }) {
  const { state, dispatch, reset } = useTable();
  const item = CHARACTERS[state.seatId].items.find((candidate) => candidate.id === itemId);
  if (!item?.use) return null;
  return (
    <button
      type="button"
      className="primary wide"
      onClick={() => {
        dispatch({ type: "draft", text: item.use });
        reset();
      }}
    >
      Usar: pasalo a la mesa
    </button>
  );
}

export const statTitle = (stat: StatId) => STAT_NAMES[stat];
export const giftTitle = (seatId: string, giftId: string) => CHARACTERS[seatId].gifts.find((gift) => gift.id === giftId)?.name ?? "Don";
export const itemTitle = (seatId: string, itemId: string) => CHARACTERS[seatId].items.find((item) => item.id === itemId)?.name ?? "Objeto";
