import { format } from "node:util";

export type LogLevel = "debug" | "info" | "warn" | "error";
/** Identifiers and counters only: never prompts, narration, transcripts or keys. */
export type LogFields = { gameId?: string; userId?: string } & Record<string, string | number | boolean | undefined>;

let structured = false;

/** Whether `ASTARION_LOG_FORMAT=json` turned stdout into one JSON object per line. */
export function structuredLogs() {
  return structured;
}

export function log(level: LogLevel, message: string, fields: LogFields = {}) {
  if (!structured) {
    console[level](message);
    return;
  }
  const defined = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, message, ...defined })}\n`);
}

/**
 * With `ASTARION_LOG_FORMAT=json`, every `console` line becomes `{"time","level","message"}` on stdout, which Railway
 * and other log stores index by level; anything else leaves the console as it is.
 */
export function configureLogs(env: NodeJS.ProcessEnv = process.env) {
  if (structured || env.ASTARION_LOG_FORMAT !== "json") return;
  const write = (level: LogLevel) => (...args: unknown[]) => log(level, format(...args));
  structured = true;
  console.debug = write("debug");
  console.log = console.info = write("info");
  console.warn = write("warn");
  console.error = write("error");
}
