import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Label, NarratorMark } from "./ui";
import { color, radius, space, type } from "./tokens";

/** Entrada: the wordmark and the table code, the big line, what to choose, and the way in at the bottom. */
export function Entrada({ code, title, lead, children, foot }: {
  code: string; title: string; lead?: string; children?: ReactNode; foot?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + space[4] }]} keyboardShouldPersistTaps="handled">
        <View style={styles.top}>
          <Text style={[type.wordmark, { color: color.ink }]}>Astarion</Text>
          <Label>{code}</Label>
        </View>
        <Text style={[type.display, { color: color.ink }]} accessibilityRole="header">{title}</Text>
        {lead && <Text style={[type.body, { color: color.inkSoft }]}>{lead}</Text>}
        {children}
      </ScrollView>
      {foot && <View style={[styles.foot, { paddingBottom: insets.bottom + space[4] }]}>{foot}</View>}
    </KeyboardAvoidingView>
  );
}

/** Ciro on the entry: the narrator mark, his name and state, and the table's status at the end. */
export function EntradaCiro({ state, aside }: { state: string; aside?: ReactNode }) {
  return (
    <View style={styles.ciro}>
      <NarratorMark />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.rowTitleStrong, { color: color.ink }]}>Ciro</Text>
        <Label>{state}</Label>
      </View>
      {aside}
    </View>
  );
}

/** A choice on the entry: a seat disc, a name and a note, and the radio at the end. */
export function ChoiceRow({ checked, onSelect, letter, title, note, last }: {
  checked: boolean; onSelect: () => void; letter?: string; title: string; note?: string; last?: boolean;
}) {
  return (
    <Pressable onPress={onSelect} accessibilityRole="radio" accessibilityState={{ checked }}
      style={({ pressed }) => [styles.row, !last && styles.divider, pressed && { opacity: 0.8 }]}>
      {letter && <Avatar initial={letter} diameter={36} />}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.rowTitleStrong, { color: color.ink }]}>{title}</Text>
        {note && <Text style={[type.meta, { color: color.ink2 }]}>{note}</Text>}
      </View>
      <View style={[styles.radio, checked && styles.radioOn]}>{checked && <View style={styles.radioDot} />}</View>
    </Pressable>
  );
}

/** A group of choices under its mono label. */
export function ChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: space[2] }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Label>{label}</Label>
      <View>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  body: { flexGrow: 1, gap: space[5], paddingHorizontal: 20, paddingBottom: space[6] },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space[2] },
  foot: { gap: space[2], paddingHorizontal: 20, paddingTop: space[3] },
  ciro: { flexDirection: "row", alignItems: "center", gap: space[3] },
  row: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: space[3] },
  divider: { borderBottomWidth: 1, borderBottomColor: color.rule },
  radio: { width: 22, height: 22, borderRadius: radius.full, borderWidth: 1.5, borderColor: color.mark, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: color.ink },
  radioDot: { width: 12, height: 12, borderRadius: radius.full, backgroundColor: color.ink },
});
