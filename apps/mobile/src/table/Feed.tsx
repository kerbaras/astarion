import { useRef } from "react";
import type { ReactElement } from "react";
import { FlatList, Image, StyleSheet, Text, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { SvgUri } from "react-native-svg";
import type { Seat } from "@astarion/table/protocol";
import { outcomeWord, readRollResult, rollLine } from "@astarion/table/rolls";
import { feedId } from "@astarion/table/state";
import type { FeedEntry } from "@astarion/table/state";
import { Label } from "../design/ui";
import { color, radius, space, type } from "../design/tokens";

/** A bundled image (`require`) or a remote one. */
export type HandoutImage = number | { uri: string };

type Props = {
  feed: FeedEntry[];
  seats: Seat[];
  playerId: string;
  /** Turns a handout's `src` into an image: a bundled asset or a URI, or null when this source has none to show. */
  asset: (src: string) => HandoutImage | null;
  empty: ReactElement;
  footer?: ReactElement;
};

/** The text table: Ciro plain on the ground, players labelled, your own lines the only bubble. Newest at the bottom. */
export function Feed({ feed, seats, playerId, asset, empty, footer }: Props) {
  const list = useRef<FlatList<FeedEntry>>(null);
  const pinned = useRef(true);
  const name = (id: string) => seats.find((seat) => seat.id === id)?.name ?? "Alguien";
  const follow = ({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }: NativeSyntheticEvent<NativeScrollEvent>) => {
    pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 120;
  };
  return (
    <FlatList
      ref={list}
      data={feed}
      keyExtractor={feedId}
      style={styles.list}
      contentContainerStyle={styles.content}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      accessibilityLabel="Historia"
      keyboardShouldPersistTaps="handled"
      // Only the reader's own scrolling unpins the story; the follow-along scroll fires onScroll mid-animation.
      onScrollEndDrag={follow}
      onMomentumScrollEnd={follow}
      onScrollToTop={() => { pinned.current = false; }}
      onContentSizeChange={() => pinned.current && list.current?.scrollToEnd({ animated: feed.length > 1 })}
      onLayout={() => pinned.current && list.current?.scrollToEnd({ animated: false })}
      renderItem={({ item, index }) => {
        const turn = turnOf(item);
        const previous = feed.slice(0, index).reduce((max, entry) => Math.max(max, turnOf(entry)), 0);
        const divider = index > 0 && turn > previous && item.kind !== "narration" ? turn : 0;
        return (
          <View style={styles.entry}>
            {divider > 0 && <Label style={styles.divider}>{`Turno ${divider}`}</Label>}
            <Line entry={item} mine={"playerId" in item && item.playerId === playerId} name={name} asset={asset} />
          </View>
        );
      }}
    />
  );
}

const turnOf = (entry: FeedEntry) => ("turn" in entry && entry.kind !== "scene" ? entry.turn ?? 0 : 0);

function Line({ entry, mine, name, asset }: { entry: FeedEntry; mine: boolean; name: (id: string) => string; asset: Props["asset"] }) {
  switch (entry.kind) {
    case "narration":
      return (
        <View style={styles.narrator}>
          <Label mark>Ciro</Label>
          <Text style={[type.narration, { color: color.ink }]}>{entry.text}</Text>
        </View>
      );
    case "action":
      return mine ? (
        <View style={styles.own}>
          <Text style={[type.body, styles.bubble]}>{entry.text}</Text>
        </View>
      ) : (
        <View style={styles.player}>
          <Label>{name(entry.playerId)}</Label>
          <Text style={[type.body, { color: color.inkSoft }]}>{entry.text}</Text>
        </View>
      );
    case "roll": {
      const word = outcomeWord(entry);
      return (
        <Label tone="quiet" style={mine ? styles.ownRoll : undefined}>
          {`${name(entry.playerId)} · ${entry.label} · ${rollLine(entry)}${word ? ` · ${word}` : ""}`}
        </Label>
      );
    }
    case "roll_result": {
      const { who, what, value, word } = readRollResult(entry);
      return <Label>{[who, what, value, word].filter(Boolean).join(" · ")}</Label>;
    }
    case "table_note":
      return (
        <View style={styles.player}>
          <Label>Mesa</Label>
          <Text style={[type.body, { color: color.ink2 }]}>{entry.text}</Text>
        </View>
      );
    case "scene":
      return <Label style={styles.divider} tone="ink">{entry.name}</Label>;
    case "handout": {
      const image = asset(entry.handout.src);
      return (
        <View style={styles.handout}>
          <Label mark>{entry.handout.kind === "map" ? "Ciro muestra un mapa" : "Ciro muestra algo"}</Label>
          {image !== null && (
            // The frame sets the size: a bundled image would otherwise bring its own pixel height.
            <View style={styles.handoutImage} accessibilityLabel={entry.handout.title} accessible>
              {typeof image === "object" && /\.svg(?:[?#]|$)/i.test(image.uri)
                ? <SvgUri uri={image.uri} width="100%" height="100%" />
                : <Image source={image} style={styles.fill} resizeMode={entry.handout.kind === "map" ? "contain" : "cover"} />}
            </View>
          )}
          <Text style={[type.rowTitleStrong, { color: color.ink }]}>{entry.handout.title}</Text>
          {entry.handout.caption ? <Text style={[type.meta, { color: color.ink2 }]}>{entry.handout.caption}</Text> : null}
        </View>
      );
    }
  }
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingTop: space[4], paddingBottom: space[5], gap: space["18px"] },
  entry: { gap: space["18px"] },
  divider: { alignSelf: "center" },
  narrator: { gap: space["6px"] },
  player: { gap: space[1] },
  own: { alignSelf: "flex-end", maxWidth: 290 },
  ownRoll: { alignSelf: "flex-end" },
  bubble: {
    paddingVertical: 10, paddingHorizontal: space["14px"], color: color.ink, backgroundColor: color.surface, borderWidth: 1, borderColor: color.edge,
    borderTopLeftRadius: radius.bubble, borderTopRightRadius: radius.bubble, borderBottomLeftRadius: radius.bubble, borderBottomRightRadius: radius.tail,
    overflow: "hidden",
  },
  handout: { gap: space[2] },
  fill: { width: "100%", height: "100%" },
  handoutImage: { width: "100%", aspectRatio: 4 / 3, overflow: "hidden", borderRadius: radius.md, backgroundColor: color.surface },
});
