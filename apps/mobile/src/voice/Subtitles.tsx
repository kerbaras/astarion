import { StyleSheet, Text, View } from "react-native";
import type { Caption } from "@astarion/table/caption";
import { Label } from "../design/ui";
import { color, space, type } from "../design/tokens";

/** What Ciro's voice is saying now, a page at a time: the words said in ink, the rest of the page waiting in grey. */
export function Subtitles({ caption }: { caption: Caption }) {
  return (
    <View style={styles.subtitles} accessibilityLiveRegion="polite" accessibilityLabel={`Ciro: ${caption.spoken} ${caption.pending}`}>
      <Label mark>Ciro</Label>
      <Text style={[type.narration, styles.line]}>
        <Text style={{ color: color.ink }}>{caption.spoken}</Text>
        {caption.spoken && caption.pending ? " " : ""}
        <Text style={{ color: color.ink3 }}>{caption.pending}</Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  subtitles: { gap: space[2], paddingHorizontal: 20, paddingVertical: space[3], borderTopWidth: 1, borderTopColor: color.rule, backgroundColor: color.ground },
  line: { minHeight: type.narration.lineHeight * 2 },
});
