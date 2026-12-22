import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { useCaption } from "@astarion/table/caption";
import { rollCheck } from "@astarion/table/dice";
import { keptIndex, landedGroups } from "@astarion/table/dice-throw";
import { clockText, hostedStatus, pauseName } from "@astarion/table/hosted-status";
import { makeRollAnswer, rollAnswerHint, rollFormula, rollTitle, thrownDice } from "@astarion/table/rolls";
import type { TableSource } from "@astarion/table/sources/source";
import { Avatar, Button, Label, NarratorMark, Status } from "../design/ui";
import { color, radius, size, space, type } from "../design/tokens";
import { CharacterSheet } from "./CharacterSheet";
import { useDiceThrow } from "./DiceThrow";
import { Feed } from "./Feed";
import type { HandoutImage } from "./Feed";
import { RollCard } from "./RollCard";
import { inputId, useHostedControls, useTurnClock } from "./useHostedControls";
import { useShake } from "./useShake";
import { useTable } from "./useTable";
import { MicIcon, SpeakerIcon } from "../voice/icons";
import { Subtitles } from "../voice/Subtitles";
import { useDictation } from "../voice/useDictation";
import { useNarration } from "../voice/useNarration";

type Props = {
  source: TableSource;
  seat: { id: string; name: string };
  /** Turns a handout's `src` into an image; hosted tables serve them from the host, a recording bundles its own. */
  asset?: (src: string) => HandoutImage | null;
  onLeave: () => void;
};

/** The longest a player can hold the mic before the clip is sent as it is. */
const PTT_CAP_S = 45;

const CONNECTION: Record<string, { tone: "live" | "narrator" | "quiet"; word: string }> = {
  connecting: { tone: "quiet", word: "Conectando" },
  live: { tone: "live", word: "En vivo" },
  reconnecting: { tone: "quiet", word: "Reconectando" },
  replay: { tone: "narrator", word: "Partida grabada" },
  ended: { tone: "quiet", word: "Terminada" },
  error: { tone: "quiet", word: "Sin conexión" },
};

/** The table on a phone: the story, the hero's sheet a tap away, and one tray for whatever the table needs now. */
export function TableScreen({ source, seat, asset = () => null, onLeave }: Props) {
  const insets = useSafeAreaInsets();
  const { state, connection } = useTable(source);
  const hosted = state.hosted;
  const controls = useHostedControls(source, state.turn, seat.id, hosted?.roll?.rollId);
  const seconds = useTurnClock(hosted ? state.deadline : null);
  const [draft, setDraft] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const narration = useNarration(source, state.feed);
  const speech = Boolean(hosted?.speech);
  const transcribe = useMemo(() => (speech && source.transcribe ? (audio: Blob) => source.transcribe!(audio) : undefined),
    [source, speech]);
  const dictation = useDictation(transcribe);

  const playing = connection.status === "live" || connection.status === "replay";
  const canAct = Boolean(playing && (hosted
    ? hosted.canAct && (hosted.freeFlow || (seconds !== 0 && !controls.confirmed))
    : true));
  const hostedRoll = hosted && canAct ? hosted.roll : null;
  const request = hosted ? undefined : state.requests.find((entry) => entry.playerId === seat.id);
  const rolling = Boolean(hostedRoll || request);
  const myTurn = Boolean(hosted && canAct && !hosted.freeFlow);
  const sheet = state.sheets[seat.id];
  const name = sheet?.name ?? seat.name;
  const receiptError = controls.receipt?.kind === "rejected" ? controls.receipt.error : null;

  const closed = !playing ? (connection.detail ?? CONNECTION[connection.status].word)
    : rolling ? "Primero respondé la tirada."
      : hosted && !canAct && !(playing && hosted.canAside && !hosted.paused) ? (hosted.paused || hosted.phase === "retryable" ? "La mesa está en pausa." : hosted.phase === "lobby" ? "La partida todavía no empezó." : "Esperá tu turno para actuar.")
        : controls.sending ? "Enviando…" : null;

  /** Sends an action; false when it was not taken, so the caller can keep the words. */
  const sendText = async (text: string) => {
    if (!text || closed) return false;
    setError(null);
    try {
      if (hosted) {
        if (!(await controls.submit({ kind: "action", text }))) return false;
      } else {
        await source.send({ kind: "action", playerId: seat.id, inputId: inputId(), turn: state.turn, text });
      }
      setDraft("");
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo enviar tu acción.");
      return false;
    }
  };
  const sendAction = () => sendText(draft.trim());

  // Ciro's voice starts on its own once there is a passage to read, until the player switches it off.
  const narrationWanted = useRef(true);
  const { available: voiceAvailable, enabled: voiceOn, start: startVoice, stop: stopVoice } = narration;
  useEffect(() => {
    if (playing && narrationWanted.current && voiceAvailable && !voiceOn) void startVoice();
  }, [playing, voiceAvailable, voiceOn, startVoice]);
  const switchVoice = () => {
    narrationWanted.current = !voiceOn;
    if (voiceOn) stopVoice();
    else void startVoice();
  };

  const micCap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const releaseMic = async () => {
    clearTimeout(micCap.current);
    const heard = await dictation.release();
    if (!heard) return;
    const text = [draft.trim(), heard].filter(Boolean).join(" ");
    if (!(await sendText(text))) setDraft(text);
  };
  const pressMic = () => {
    if (closed) return;
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    dictation.press();
    micCap.current = setTimeout(() => void releaseMic(), PTT_CAP_S * 1000);
  };
  useEffect(() => () => clearTimeout(micCap.current), []);
  // A roll prompt or a closed table takes the mic button away mid-hold, so its release never fires: drop the clip.
  const micShown = !rolling && !closed;
  const { release: releaseDictation } = dictation;
  useEffect(() => {
    if (micShown) return;
    clearTimeout(micCap.current);
    void releaseDictation(true);
  }, [micShown, releaseDictation]);

  const reading = narration.reading;
  const passage = reading ? state.feed.find((entry): entry is Extract<typeof entry, { kind: "narration" }> =>
    entry.kind === "narration" && entry.audio?.cursor === reading.cursor) : undefined;
  const caption = useCaption(passage ? { id: passage.id, text: passage.text, animate: false, audio: passage.audio } : null,
    narration.playhead);

  // Rolled from the phone, the dice fly across the screen. A hosted roll is rolled by the table:
  // the dice tumble until this seat's result comes back, then land on it.
  const toss = useDiceThrow();
  const awaitingRoll = useRef<{ rollId: string; seen: Set<string>; sides: number; count: number } | null>(null);
  useEffect(() => {
    const awaiting = awaitingRoll.current;
    if (!awaiting) return;
    // The table can ask for the next roll (a hit's damage) before it publishes this one: nothing to land on yet.
    const asked = hosted?.roll?.rollId;
    if (!toss.active || (asked && asked !== awaiting.rollId)) {
      if (toss.active) toss.cancel();
      awaitingRoll.current = null;
      return;
    }
    const fresh = state.feed.filter((entry): entry is Extract<typeof entry, { kind: "roll_result" }> =>
      entry.kind === "roll_result" && !awaiting.seen.has(entry.id));
    const groups = thrownDice(fresh, name, awaiting.sides, awaiting.count);
    if (groups === undefined) return;
    awaitingRoll.current = null;
    const landing = landedGroups(groups ?? []);
    if (landing.length) toss.land(landing);
    else toss.cancel();
  }, [state.feed, hosted?.roll?.rollId, name, toss]);

  const roll = async (answer?: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (hostedRoll) {
      const { rollId, dice: { sides, count } } = hostedRoll;
      if (!answer && toss.start({ groups: [{ sides, count }] })) {
        const seen = new Set(state.feed.flatMap((entry) => (entry.kind === "roll_result" ? [entry.id] : [])));
        awaitingRoll.current = { rollId, seen, sides, count };
      }
      const accepted = await controls.submit({ kind: "roll_answer", rollId: hostedRoll.rollId, answer: answer ?? (hosted?.manualRolls ? makeRollAnswer(hostedRoll) : undefined) });
      if (!accepted && !answer) toss.cancel();
    } else if (request) {
      const rolled = answer ? { rolls: [Number(answer)] } : rollCheck(request.sides, request.mode, request.modifier);
      if (!answer) {
        toss.start({ groups: [{ sides: request.sides, count: rolled.rolls.length }],
          landing: [{ sides: request.sides, faces: rolled.rolls, kept: keptIndex(rolled.rolls, request.mode) }] });
      }
      await source.send({
        kind: "roll", playerId: seat.id, inputId: inputId(), turn: state.turn, requestId: request.id,
        sides: request.sides, rolls: rolled.rolls, modifier: request.modifier, ...(request.mode && { mode: request.mode }),
      });
    }
  };

  // Typing a real die's face turns shaking off, so the phone never answers for that die.
  const [realDieFor, setRealDieFor] = useState<string | null>(null);
  const rollKey = hostedRoll?.rollId ?? request?.id ?? null;
  const shakeToRoll = rollKey !== null && realDieFor !== rollKey && !controls.sending && !toss.active;
  useShake(shakeToRoll, () => void roll());

  const start = async () => {
    if (!source.start || starting) return;
    setStarting(true);
    setError(null);
    try { await source.start(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo empezar la partida."); }
    finally { setStarting(false); }
  };

  const rollCard = hostedRoll ? (
    <RollCard key={hostedRoll.rollId} title={rollTitle(hostedRoll.label)} reason={hostedRoll.roll} terms={hostedRoll.dice.terms}
      formula={`${hostedRoll.dice.count > 1 ? hostedRoll.dice.count : ""}${rollFormula(hostedRoll.dice.sides, hostedRoll.dice.terms, 0)}`}
      single={hostedRoll.dice.count === 1 && !hostedRoll.dice.keep ? { sides: hostedRoll.dice.sides } : undefined}
      manual={Boolean(hosted?.manualRolls)} hint={rollAnswerHint(hostedRoll.dice)} sending={controls.sending} shake error={receiptError}
      onReal={(real) => setRealDieFor(real ? hostedRoll.rollId : null)}
      onRoll={() => void roll()}
      onAnswer={(answer) => {
        const { count, keep, terms } = hostedRoll.dice;
        void roll(count === 1 && !keep ? String(Number(answer) + terms.reduce((sum, term) => sum + term.value, 0)) : answer);
      }} />
  ) : request ? (
    <RollCard key={request.id} title={rollTitle(request.label)} terms={request.terms ?? []}
      reason={request.dc === undefined ? undefined : `Necesitás ${request.dc} o más.`}
      formula={rollFormula(request.sides, request.terms, request.modifier)}
      single={request.mode && request.mode !== "normal" ? undefined : { sides: request.sides }} manual sending={false} shake
      onReal={(real) => setRealDieFor(real ? request.id : null)}
      onRoll={() => void roll()} onAnswer={(answer) => void roll(answer)} />
  ) : null;

  const status = CONNECTION[connection.status];
  const offline = connection.status === "reconnecting";
  const collecting = hosted && !offline && !hosted.paused && hosted.phase === "waiting";

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={[styles.top, { paddingTop: insets.top + space[2] }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[type.barTitle, { color: color.ink }]} numberOfLines={1}>{state.scene?.name ?? "Astarion"}</Text>
          <Status tone={status.tone}>{status.word}</Status>
        </View>
        {narration.available && (
          <Pressable onPress={switchVoice} accessibilityRole="switch" accessibilityState={{ checked: voiceOn }}
            accessibilityLabel="Voz de Ciro" hitSlop={4} style={({ pressed }) => [styles.voice, pressed && { opacity: 0.8 }]}>
            <SpeakerIcon on={voiceOn} color={voiceOn ? color.ink : color.ink2} />
          </Pressable>
        )}
        <Pressable onPress={() => setSheetOpen(true)} accessibilityRole="button" accessibilityLabel={`Hoja de ${name}`} hitSlop={4}>
          <Avatar initial={name[0] ?? "?"} />
        </Pressable>
        <Button variant="link" onPress={onLeave}>Salir</Button>
      </View>

      <Feed feed={state.feed} seats={state.seats} playerId={seat.id} asset={asset}
        empty={
          <View style={styles.empty}>
            <NarratorMark size={48} />
            <Text style={[type.body, { color: color.ink2, textAlign: "center" }]}>
              {playing ? "Ciro prepara la escena." : "Conectando con la mesa…"}
            </Text>
          </View>
        }
        footer={state.ending ? (
          <View style={styles.note}>
            <Label mark>Fin de la partida</Label>
            {state.ending.recap.map((line) => <Text key={line} style={[type.body, { color: color.ink }]}>{line}</Text>)}
          </View>
        ) : undefined} />

      {voiceOn && caption && <Subtitles caption={caption} />}

      <View style={[styles.tray, { paddingBottom: insets.bottom + space[3] }]}>
        {hosted && (
          <View style={styles.statusLine}>
            <Label>{`${hostedStatus(hosted, seat.id, { offline })}${collecting && !hosted.freeFlow && hosted.ready ? " · Confirmaste" : ""}`}</Label>
            {collecting && seconds !== null && <Label tone="ink">{clockText(seconds)}</Label>}
            {connection.status === "live" && !hosted.paused && (hosted.phase === "retryable" ? (
              <Button variant="link" disabled={controls.sending || Boolean(hosted.pauseReason)} onPress={() => void controls.retry()}>Retomar turno</Button>
            ) : myTurn && !hostedRoll && (
              <Button variant="link" disabled={controls.sending || hosted.ready} onPress={() => void controls.submit({ kind: "ready" })}>Pasar turno</Button>
            ))}
          </View>
        )}
        {hosted?.pauseReason && <Text style={[type.bodySm, { color: color.ink2 }]} accessibilityRole="text">{hosted.pauseReason}</Text>}
        {hosted?.phase === "lobby" && playing && (
          <View style={styles.note}>
            <Label>Sala abierta</Label>
            <Text style={[type.heading, { color: color.ink }]}>{`En la mesa: ${state.seats.map((entry) => entry.name).join(", ")}`}</Text>
            <Text style={[type.bodySm, { color: color.inkSoft }]}>
              Compartí el enlace con quien falte. Cuando estén todos, cualquiera empieza la partida.
            </Text>
            {source.start && <Button busy={starting} onPress={() => void start()}>Empezar la partida</Button>}
          </View>
        )}
        {hosted?.paused && playing && (
          <View style={styles.note}>
            <Label>{`${pauseName(hosted)} · Tu asiento sigue activo`}</Label>
            <Text style={[type.heading, { color: color.ink }]}>
              {hosted.pause?.cause === "narration" ? "Tu asiento y tus acciones están a salvo" : "Tu asiento sigue activo"}
            </Text>
            <Text style={[type.bodySm, { color: color.inkSoft }]}>
              {hosted.pause?.cause === "narration"
                ? "Ciro no pudo validar el relato de este turno y la mesa se pausó para no inventar nada. No te desconectaste ni tenés que volver a entrar."
                : "El anfitrión pausó la mesa por un momento. Tus acciones están a salvo; no hace falta volver a entrar ni reenviar nada."}
            </Text>
          </View>
        )}
        {rollCard}
        {(error ?? (rolling ? null : dictation.error ?? receiptError)) && (
          <Text style={[type.bodySm, { color: color.danger }]} accessibilityRole="alert">{error ?? dictation.error ?? receiptError}</Text>
        )}
        {!rolling && (
          <View style={styles.composer}>
            {dictation.talking || dictation.transcribing ? (
              <View style={styles.listening} accessibilityRole="text" accessibilityLiveRegion="polite">
                {dictation.talking ? <View style={styles.liveDot} /> : <ActivityIndicator size="small" color={color.ink2} />}
                <Text style={[type.body, { flex: 1, color: color.ink }]} numberOfLines={1}>
                  {dictation.talking ? "Te escucho · soltá para enviar" : "Pasando tu voz a texto…"}
                </Text>
                {dictation.talking && <Text style={[type.readout, { color: color.ink2 }]}>{clockText(dictation.elapsed)}</Text>}
              </View>
            ) : (
              <TextInput value={draft} onChangeText={setDraft} editable={!closed} onSubmitEditing={() => void sendAction()}
                placeholder={closed ?? `¿Qué hace ${name}?`} placeholderTextColor={color.ink2} returnKeyType="send"
                keyboardAppearance="dark" selectionColor={color.ink} style={[type.body, styles.input]} maxLength={1000}
                accessibilityLabel="Mensaje para la mesa" />
            )}
            {dictation.available && (!draft.trim() || dictation.talking || dictation.transcribing) ? (
              <Pressable onPressIn={pressMic} onPressOut={() => void releaseMic()} disabled={Boolean(closed) || dictation.transcribing}
                accessibilityRole="button" accessibilityLabel="Mantené apretado para hablar" hitSlop={6}
                style={[styles.send, dictation.talking && styles.micHeld, (closed || dictation.transcribing) && { opacity: 0.4 }]}>
                <MicIcon color={color.onInk} />
              </Pressable>
            ) : (
              <Pressable onPress={() => void sendAction()} disabled={Boolean(closed) || !draft.trim()} accessibilityRole="button"
                accessibilityLabel="Enviar" style={[styles.send, (closed || !draft.trim()) && { opacity: 0.4 }]}>
                <Text style={[type.actionLg, { color: color.onInk }]}>↑</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>

      <CharacterSheet sheet={sheet} visible={sheetOpen} onClose={() => setSheetOpen(false)} />
      {toss.layer}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.ground },
  top: {
    flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: 20, paddingBottom: space[3],
    borderBottomWidth: 1, borderBottomColor: color.rule,
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4], paddingVertical: space[12] },
  tray: { gap: space[3], paddingHorizontal: 20, paddingTop: space[3], borderTopWidth: 1, borderTopColor: color.rule, backgroundColor: color.ground },
  statusLine: { minHeight: size.target, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space[3] },
  note: { gap: space[2], padding: space[4], borderRadius: radius.md, backgroundColor: color.surface, borderWidth: 1, borderColor: color.edge },
  composer: {
    height: 52, flexDirection: "row", alignItems: "center", gap: space[2], paddingLeft: space[4], paddingRight: 6,
    borderRadius: radius.full, backgroundColor: color.surface, borderWidth: 1, borderColor: color.edge,
  },
  input: { flex: 1, height: size.target, color: color.ink, paddingVertical: 0 },
  voice: { width: size.discMd, height: size.discMd, alignItems: "center", justifyContent: "center", borderRadius: radius.full, borderWidth: 1, borderColor: color.edge },
  listening: { flex: 1, height: size.target, flexDirection: "row", alignItems: "center", gap: space[2] },
  liveDot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: color.danger },
  micHeld: { transform: [{ scale: 1.15 }] },
  send: { width: size.discMd, height: size.discMd, alignItems: "center", justifyContent: "center", borderRadius: radius.full, backgroundColor: color.ink },
});
