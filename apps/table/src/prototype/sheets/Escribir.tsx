import { useId, useState } from "react";
import { actorName } from "../data/party";
import { useTable } from "../state/context";
import { isMyTurn } from "../state/table";
import { Icon } from "../../design/Icon";

export function Escribir() {
  const { state, dispatch, back } = useTable();
  const [text, setText] = useState(state.draft ?? "");
  const fieldId = useId();
  const callout = state.mode === "combate" && !isMyTurn(state);
  const send = () => {
    if (!text.trim()) return;
    dispatch({ type: "send", text: text.trim() });
    back();
  };
  return (
    <form
      className="escribir"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label htmlFor={fieldId} className="a-label">
        {callout ? "Aviso rápido: una frase, no gasta tu turno" : `Lo que dice o hace ${actorName(state.seatId)}`}
      </label>
      <textarea
        id={fieldId}
        className="a-field field-area"
        rows={4}
        value={text}
        maxLength={callout ? 120 : 600}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        placeholder={callout ? "¡Cuidado atrás!" : "Me acerco despacio a la puerta…"}
      />
      <button type="submit" className="a-btn a-btn--primary a-btn--block" disabled={!text.trim()}>
        <Icon name="send" size="sm" />
        Enviar
      </button>
    </form>
  );
}
