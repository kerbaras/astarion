import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { RollTerm } from "@astarion/table/protocol";
import { addsSentence, pickerReadout } from "@astarion/table/rolls";
import { Button, Label } from "../design/ui";
import { color, radius, space, type } from "../design/tokens";

type Props = {
  title: string;
  reason?: string;
  formula: string;
  terms: RollTerm[];
  /** One die whose face the player can type when they rolled a real one. */
  single?: { sides: number };
  /** The host lets players roll their own dice and say what came up. */
  manual: boolean;
  hint?: string;
  sending: boolean;
  /** Shaking the phone rolls too. */
  shake?: boolean;
  /** The player switched to typing what a real die showed, or back. */
  onReal?: (real: boolean) => void;
  error?: string | null;
  onRoll: () => void;
  onAnswer: (answer: string) => void;
};

/** Ciro asks for a roll: the command, why, what gets added, and the way to roll it from the phone or a real die. */
export function RollCard({ title, reason, formula, terms, single, manual, hint, sending, shake, onReal, error, onRoll, onAnswer }: Props) {
  const [real, setRealState] = useState(false);
  const setReal = (value: boolean) => {
    setRealState(value);
    onReal?.(value);
  };
  const [answer, setAnswer] = useState("");
  const face = single && /^\d+$/.test(answer) ? Number(answer) : null;
  const valid = single ? face !== null && face >= 1 && face <= single.sides : Boolean(answer.trim());
  const adds = addsSentence(terms);
  return (
    <View style={styles.card} accessibilityRole="alert">
      <Label mark>Ciro pide una tirada</Label>
      <Text style={[type.title, { color: color.ink }]}>{title}</Text>
      {reason ? <Text style={[type.bodySm, { color: color.inkSoft }]}>{reason}</Text> : null}
      <Text style={[type.readout, { color: color.ink2 }]}>{reason ? adds ?? formula : adds ? `${formula} · ${adds}` : formula}</Text>
      {error ? <Text style={[type.bodySm, { color: color.danger }]} accessibilityRole="alert">{error}</Text> : null}
      {!real ? (
        <View style={styles.actions}>
          <Button large busy={sending} onPress={onRoll}>Tirar el dado</Button>
          {shake && <Text style={[type.meta, styles.hint]}>O agitá el teléfono para tirar.</Text>}
          {manual && <Button variant="link" onPress={() => setReal(true)}>Ya tiré con un dado ›</Button>}
        </View>
      ) : (
        <View style={styles.actions}>
          <TextInput value={answer} onChangeText={setAnswer} keyboardType={single ? "number-pad" : "default"} autoFocus
            placeholder={single ? `Lo que salió en el d${single.sides}` : "Lo que salió"} placeholderTextColor={color.ink2}
            keyboardAppearance="dark" selectionColor={color.ink} style={[type.figure, styles.input]} maxLength={single ? 3 : 1000}
            accessibilityLabel="Lo que salió" />
          <Text style={[type.readout, { color: color.ink2 }]}>
            {single && face !== null && valid ? pickerReadout(face, single.sides, terms) : hint}
          </Text>
          <Button large busy={sending} disabled={!valid} onPress={() => onAnswer(answer.trim())}>Enviar tirada</Button>
          <Button variant="link" onPress={() => setReal(false)}>Tirar con el teléfono ›</Button>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: space[2], padding: space[5], borderRadius: radius.md, backgroundColor: color.surface, borderWidth: 1, borderColor: color.edge },
  actions: { gap: space[2], marginTop: space[2] },
  hint: { color: color.ink2, textAlign: "center" },
  input: {
    height: 52, paddingHorizontal: space[4], borderRadius: radius.sm, backgroundColor: color.surface2,
    borderWidth: 1, borderColor: color.edge, color: color.ink,
  },
});
