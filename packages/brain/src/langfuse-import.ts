import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { langfuseExporter } from "./langfuse.js";
import type { TurnTrace } from "./observability.js";

const entry = z.object({
  at: z.iso.datetime({ offset: true }).transform(Date.parse),
  turn: z.int().positive(),
  playerId: z.string().optional(),
});
const auditEntry = z.discriminatedUnion("event", [
  entry.extend({ event: z.literal("action"), playerId: z.string(), text: z.string() }),
  entry.extend({ event: z.literal("tool"), name: z.string(), ok: z.boolean(), seq: z.int().optional() }),
  entry.extend({ event: z.literal("narration"), kind: z.enum(["dm", "table"]), text: z.string(), seq: z.int().optional() }),
  entry.extend({ event: z.literal("turn_error"), recovered: z.boolean().optional() }),
]);

type AuditTurn = {
  trace: TurnTrace;
  actions: { playerId: string; text: string; at: string }[];
  narration: { kind: string; playerId?: string; text: string; at: string; seq?: number }[];
};

function canonTypes(path: string, gameId: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT seq, json_extract(event_json, '$.type') AS type
      FROM canon_events WHERE json_extract(event_json, '$.sessionId') = ?
    `).all(gameId);
    if (!rows.length) throw new Error("The SQLite log has no canon for the selected game.");
    return new Map(rows.map(({ seq, type }) => [Number(seq), String(type)]));
  } finally {
    db.close();
  }
}

function auditTraces(log: string, gameId: string, canon: ReadonlyMap<number, string>) {
  const turns = new Map<number, AuditTurn>();
  for (const [index, line] of log.split("\n").entries()) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`Invalid JSON on audit line ${index + 1}.`);
    }
    if (row?.gameId !== gameId || !["action", "tool", "narration", "turn_error"].includes(row.event)) continue;
    const parsed = auditEntry.safeParse(row);
    if (!parsed.success) throw new Error(`Invalid turn entry on audit line ${index + 1}.`);
    const event = parsed.data;
    const { turn, at, playerId } = event;
    const timestamp = new Date(at).toISOString();
    let group = turns.get(turn);
    if (!group) {
      const actions: AuditTurn["actions"] = [];
      const narration: AuditTurn["narration"] = [];
      const id = createHash("sha256").update(JSON.stringify(["astarion-audit", gameId, turn])).digest("hex").slice(0, 32);
      group = {
        trace: {
          id, name: `dm.turn ${turn}`, sessionId: gameId, start: at, end: at, observations: [],
          input: { turn, actions }, output: { narration },
        },
        actions, narration,
      };
      turns.set(turn, group);
    }
    const { trace, actions, narration } = group;
    trace.start = Math.min(trace.start, at);
    trace.end = Math.max(trace.end, at);
    if (event.event === "action") actions.push({ playerId: event.playerId, text: event.text, at: timestamp });
    if (event.event === "narration") narration.push({ kind: event.kind, playerId, text: event.text, at: timestamp, seq: event.seq });
    if (event.event === "turn_error" && !event.recovered) trace.failed = true;
    if (event.event === "tool") {
      trace.observations.push({
        kind: "tool", name: event.name, callId: `audit-tool-${trace.observations.length + 1}`,
        start: at, end: at, input: { playerId },
        output: { ok: event.ok, seq: event.seq, canonType: event.seq === undefined ? undefined : canon.get(event.seq) },
        failed: !event.ok,
      });
    }
  }
  return [...turns].sort(([a], [b]) => a - b).map(([turn, { trace }]) => ({ turn, trace }));
}

export async function importLangfuse(log: string, sqlite: string, gameId: string, env = process.env) {
  const send = langfuseExporter(env);
  if (!send) throw new Error("Set LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY before importing.");
  const traces = auditTraces(readFileSync(log, "utf8"), gameId, canonTypes(sqlite, gameId));
  if (!traces.length) throw new Error("The audit log has no turns for the selected game.");
  for (const [i, { turn, trace }] of traces.entries()) {
    try {
      await send(trace);
    } catch (error) {
      throw new Error(`Langfuse import stopped at turn ${turn} (${i} traces accepted): ${(error as Error).message}`);
    }
  }
  return traces.length;
}
