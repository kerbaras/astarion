import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { STAT_IDS } from "@astarion/table/protocol";
import type { Sheet } from "@astarion/table/protocol";
import { STAT_NAMES, jobLabel } from "@astarion/table/seats";
import { Avatar, Button, Chip, Label, Meter, StatCell } from "../design/ui";
import { color, radius, size, space, type } from "../design/tokens";

const signed = (value: number) => (value < 0 ? `−${-value}` : `+${value}`);

function subtitle({ job, gender, level, defense, system }: Sheet) {
  const parts = system
    ? [job, system.label, system.showVitals !== false && defense !== undefined ? `${system.defenseLabel} ${defense}` : null]
    : [jobLabel(job, gender), `Nivel ${level}`, defense === undefined ? null : `Defensa ${defense}`];
  return parts.filter(Boolean).join(" · ");
}

function Row({ title, meta, trailing, figure }: { title: string; meta?: string; trailing: string; figure?: boolean }) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.rowTitle, { color: color.ink }]}>{title}</Text>
        {meta ? <Text style={[type.meta, { color: color.ink2 }]}>{meta}</Text> : null}
      </View>
      <Text style={[figure ? type.figure : type.meta, { color: figure ? color.ink : color.ink2 }]}>{trailing}</Text>
    </View>
  );
}

/** The hero's sheet in a bottom sheet: vitals, attributes, skills, abilities and what they carry. */
export function CharacterSheet({ sheet, visible, onClose }: { sheet: Sheet | undefined; visible: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Cerrar" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + space[4] }]}>
        <View style={styles.grabber} />
        {!sheet ? (
          <Text style={[type.body, styles.empty]}>Tu hoja aparece cuando Ciro arma la escena.</Text>
        ) : (
          <ScrollView contentContainerStyle={styles.body}>
            <View style={styles.head}>
              <Avatar initial={sheet.name[0] ?? "?"} diameter={size.discXl} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[type.headingLg, { color: color.ink }]}>{sheet.name}</Text>
                <Text style={[type.meta, { color: color.ink2 }]}>
                  {subtitle(sheet)}
                </Text>
              </View>
            </View>
            {sheet.system?.showVitals !== false && (
              <View style={styles.section}>
                <Meter tag="PV" value={sheet.hp} max={sheet.maxHp} />
                <Meter tag="PM" value={sheet.mp} max={sheet.maxMp} magic />
              </View>
            )}
            {sheet.conditions.length > 0 && (
              <View style={styles.chips}>{sheet.conditions.map((condition) => <Chip key={condition}>{condition}</Chip>)}</View>
            )}
            {sheet.system ? (
              <>
                <View style={styles.section}>
                  <Label>{`Atributos · ${sheet.system.label}`}</Label>
                  {sheet.system.attributes.map(({ label, value, detail }) => (
                    <Row key={label} title={label.charAt(0).toUpperCase() + label.slice(1)} meta={detail} trailing={String(value)} figure />
                  ))}
                  {sheet.system.facts.map(({ label, value }) => <Row key={label} title={label} trailing={value} />)}
                </View>
                {sheet.system.resources.length > 0 && (
                  <View style={styles.section}>
                    <Label>Recursos</Label>
                    {sheet.system.resources.map(({ label, remaining, max }) => (
                      <Row key={label} title={label} trailing={`${remaining}/${max}`} figure />
                    ))}
                  </View>
                )}
              </>
            ) : (
              <View style={styles.section}>
                <Label>Atributos</Label>
                {[STAT_IDS.slice(0, 3), STAT_IDS.slice(3)].map((row) => (
                  <View key={row.join()} style={styles.stats}>
                    {row.map((id) => <StatCell key={id} value={signed(sheet.stats[id])} label={STAT_NAMES[id]} />)}
                  </View>
                ))}
              </View>
            )}
            {sheet.skills.length > 0 && (
              <View style={styles.section}>
                <Label>Habilidades</Label>
                <View style={styles.chips}>{sheet.skills.map((skill) => <Chip key={skill.id}>{skill.label}</Chip>)}</View>
              </View>
            )}
            {sheet.abilities.some((ability) => ability.learned) && (
              <View style={styles.section}>
                <Label>Grimorio</Label>
                {sheet.abilities.filter((ability) => ability.learned).map((ability) => (
                  <View key={ability.id} style={styles.row}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[type.rowTitle, { color: color.ink }]}>{ability.name}</Text>
                      <Text style={[type.meta, { color: color.ink2 }]}>{ability.summary}</Text>
                    </View>
                    <Text style={[type.count, { color: color.magic }]}>{`${ability.cost} PM`}</Text>
                  </View>
                ))}
              </View>
            )}
            {!sheet.system && <View style={styles.section}>
              <Label>{`Inventario · ${sheet.inventory.coins} monedas`}</Label>
              {[...sheet.inventory.weapons, ...sheet.inventory.armor, ...sheet.inventory.consumables].map((item, index) => (
                <View key={`${item.id}-${index}`} style={styles.row}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[type.rowTitle, { color: color.ink }]}>{item.name}</Text>
                    {item.detail ? <Text style={[type.meta, { color: color.ink2 }]}>{item.detail}</Text> : null}
                  </View>
                  <Text style={[type.count, { color: color.ink2 }]}>
                    {"count" in item ? `×${item.count}` : item.equipped ? "Equipado" : item.damage ?? ""}
                  </Text>
                </View>
              ))}
            </View>}
          </ScrollView>
        )}
        <Button large onPress={onClose}>Volver a la mesa</Button>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: color.scrim },
  sheet: {
    maxHeight: "88%", paddingTop: 10, paddingHorizontal: 20, gap: space[4], backgroundColor: color.surface,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: 1, borderColor: color.edge, borderBottomWidth: 0,
  },
  grabber: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: color.edgeStrong },
  empty: { color: color.ink2, paddingVertical: space[6] },
  body: { gap: space[5], paddingTop: space[2] },
  head: { flexDirection: "row", alignItems: "center", gap: space[3] },
  section: { gap: space[3] },
  stats: { flexDirection: "row", gap: space[2] },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  row: { flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[2], borderBottomWidth: 1, borderBottomColor: color.rule },
});
