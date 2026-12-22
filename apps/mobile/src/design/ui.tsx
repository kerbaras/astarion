import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { StyleProp, TextInputProps, TextStyle, ViewStyle } from "react-native";
import { color, radius, size, space, type } from "./tokens";

/** Uppercase mono label in `ink-2`: who speaks, what a section holds. */
export function Label({ children, mark, tone = "quiet", style }: {
  children: ReactNode; mark?: boolean; tone?: "quiet" | "ink"; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.labelRow, style]}>
      {mark && <NarratorMark size={12} />}
      <Text style={[type.label, { color: tone === "ink" ? color.ink : color.ink2 }]}>{children}</Text>
    </View>
  );
}

/** Ciro's ring: the only orange on the screen. */
export function NarratorMark({ size: diameter = size.discMd }: { size?: number }) {
  const border = diameter <= 12 ? 2 : diameter <= 30 ? 2.5 : 3;
  return (
    <View style={{
      width: diameter, height: diameter, borderRadius: radius.full, borderWidth: border, borderColor: color.narrator,
      ...(diameter > 12 && { shadowColor: color.narrator, shadowOpacity: 0.8, shadowRadius: 7, shadowOffset: { width: 0, height: 0 } }),
    }} />
  );
}

/** A live or waiting status: a 6px dot and mono words. */
export function Status({ tone, children }: { tone: "live" | "narrator" | "quiet"; children: ReactNode }) {
  const dot = tone === "live" ? color.live : tone === "narrator" ? color.narrator : color.mark;
  return (
    <View style={styles.labelRow} accessibilityRole="text">
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={[type.label, { color: color.ink2 }]}>{children}</Text>
    </View>
  );
}

type ButtonProps = {
  children: ReactNode; onPress?: () => void; disabled?: boolean; busy?: boolean;
  variant?: "primary" | "outline" | "link"; large?: boolean; style?: StyleProp<ViewStyle>; accessibilityLabel?: string;
  /** A mark before the words, such as a sign-in provider's logo. */
  icon?: ReactNode;
};

/** The pills of the design system: one `ink` primary per screen, outline pills, and quiet text links. */
export function Button({ children, onPress, disabled, busy, variant = "primary", large, style, accessibilityLabel, icon }: ButtonProps) {
  const primary = variant === "primary";
  const text: StyleProp<TextStyle> = [
    large ? type.actionLg : variant === "link" ? type.link : type.action,
    { color: primary ? color.onInk : variant === "link" ? color.ink2 : color.ink },
    variant === "outline" && { fontSize: 13 },
  ];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, busy }}
      disabled={disabled || busy} onPress={onPress} hitSlop={variant === "link" ? 6 : undefined}
      style={({ pressed }) => [styles.button, large && styles.buttonLarge, icon !== undefined && styles.withIcon, styles[variant],
        (disabled || busy) && styles.disabled, pressed && styles.pressed, style]}>
      {busy && primary ? <ActivityIndicator color={color.onInk} /> : <>{icon}<Text style={text}>{children}</Text></>}
    </Pressable>
  );
}

/** A text field on `surface`, its label above it. */
export function Field({ label, style, ...input }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Label>{label}</Label>
      <TextInput placeholderTextColor={color.ink2} selectionColor={color.ink} keyboardAppearance="dark"
        style={[type.body, styles.input, style]} {...input} />
    </View>
  );
}

/** A seat disc with the hero's initial. */
export function Avatar({ initial, diameter = size.discMd }: { initial: string; diameter?: number }) {
  return (
    <View style={[styles.avatar, { width: diameter, height: diameter }]}>
      <Text style={[type.rowTitleStrong, { color: color.ink, fontSize: diameter >= 48 ? 17 : 15 }]}>{initial.toUpperCase()}</Text>
    </View>
  );
}

/** A PV or PM meter: tag, 8px track and count. */
export function Meter({ tag, value, max, magic }: { tag: string; value: number; max: number; magic?: boolean }) {
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <View style={styles.meter} accessibilityLabel={`${tag} ${value} de ${max}`}>
      <Text style={[type.label, styles.meterTag]}>{tag}</Text>
      <View style={styles.meterTrack}>
        <View style={[styles.meterBar, { width: `${share * 100}%`, backgroundColor: magic ? color.magic : color.ink }]} />
      </View>
      <Text style={[type.count, styles.meterCount]}><Text style={{ color: color.ink }}>{value}</Text>/{max}</Text>
    </View>
  );
}

/** One attribute: the modifier big in mono, its name under it. */
export function StatCell({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={[type.figureXl, { color: color.ink }]}>{value}</Text>
      <Text style={[type.micro, { color: color.ink2 }]}>{label}</Text>
    </View>
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return <View style={styles.chip}><Text style={[type.chip, { color: color.ink }]}>{children}</Text></View>;
}

const styles = StyleSheet.create({
  labelRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  dot: { width: 6, height: 6, borderRadius: radius.full },
  button: { minHeight: size.target, paddingHorizontal: 22, alignItems: "center", justifyContent: "center", borderRadius: radius.full },
  buttonLarge: { minHeight: size.action, alignSelf: "stretch" },
  withIcon: { flexDirection: "row", gap: space["10px"] },
  primary: { backgroundColor: color.ink },
  outline: { paddingHorizontal: space["18px"], borderWidth: 1, borderColor: color.edge },
  link: { paddingHorizontal: space[3] },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.8 },
  field: { gap: space[2] },
  input: {
    minHeight: 52, paddingHorizontal: space[4], borderRadius: radius.sm, backgroundColor: color.surface,
    borderWidth: 1, borderColor: color.edge, color: color.ink,
  },
  avatar: { alignItems: "center", justifyContent: "center", borderRadius: radius.full, backgroundColor: color.surface2, borderWidth: 1, borderColor: color.edge },
  meter: { flexDirection: "row", alignItems: "center", gap: 10 },
  meterTag: { width: 22, color: color.ink2 },
  meterTrack: { flex: 1, height: 8, overflow: "hidden", borderRadius: radius.xs, backgroundColor: color.surface2 },
  meterBar: { height: "100%" },
  meterCount: { minWidth: 52, textAlign: "right", color: color.ink2 },
  stat: {
    flex: 1, height: 68, alignItems: "center", justifyContent: "center", gap: 2, borderRadius: radius.sm,
    backgroundColor: color.surface2, borderWidth: 1, borderColor: color.edge,
  },
  chip: {
    height: size.chip, paddingHorizontal: 12, justifyContent: "center", borderRadius: radius.full,
    backgroundColor: color.surface2, borderWidth: 1, borderColor: color.edge,
  },
});
