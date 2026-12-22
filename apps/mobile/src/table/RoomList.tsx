import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { roomClosing, roomStatus } from "@astarion/table/sources/rooms";
import type { Room } from "@astarion/table/sources/rooms";
import { Button, Label } from "../design/ui";
import { color, space, type } from "../design/tokens";

export const enterTable = (link: string) => router.push({ pathname: "/mesa", params: { link } });

/** The tables the account opened or sits at, each one a tap from its seat; the owner can close or end one. */
export function RoomList({ rooms, origin, onClose }: { rooms: Room[]; origin: string; onClose?: (room: Room) => void }) {
  if (rooms.length === 0) return null;
  return (
    <View style={{ gap: space[2] }}>
      <Label>Tus mesas</Label>
      {rooms.map((room, index) => (
        <View key={room.gameId} style={[styles.room, index < rooms.length - 1 && styles.divider]}>
          <Pressable accessibilityRole="link" onPress={() => enterTable(`${origin}${room.link}`)}
            style={({ pressed }) => [styles.row, pressed && { opacity: 0.8 }]}>
            <Text style={[type.rowTitleStrong, { color: color.ink }]}>{room.kit.title}</Text>
            <Text style={[type.meta, { color: color.ink2 }]}>{`${roomStatus(room)}${room.owner ? " · La abriste vos" : ""}`}</Text>
          </Pressable>
          {onClose && room.owner && (
            <Button variant="link" accessibilityLabel={`${roomClosing(room).action} ${room.kit.title}`}
              onPress={() => onClose(room)}>{roomClosing(room).action}</Button>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  room: { flexDirection: "row", alignItems: "center", gap: space[3] },
  row: { flex: 1, minHeight: 58, justifyContent: "center", gap: 2 },
  divider: { borderBottomWidth: 1, borderBottomColor: color.rule },
});
