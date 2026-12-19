import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { DmModel, Message, Tool } from "@astarion/dm-agent";

const planTool = "submit_turn_plan";
const exchangeFile = /^\d{4}\.(?:request|reply)\.json$/u;

/**
 * A Brain played by an outside agent (e.g. a Devin session) through files in `dir`.
 * Each turn-plan request becomes `NNNN.request.json`, whose `system` and `tools` name files
 * written once per distinct content; the agent answers with the submit_turn_plan arguments in
 * `NNNN.reply.json`, or calls another offered tool with `{"call": "<tool>", "args": {...}}`, whose result
 * arrives in the next request. A validator rejection arrives as the next request with the reason appended.
 * `dir` must hold no earlier run's request or reply files, so a stale reply is never reused.
 * Every other call (intent checks, storyteller, cartographer) goes to `fallback`.
 */
export function externalBrain(dir: string, fallback: DmModel, options: { timeoutMs: number; pollMs?: number }): DmModel {
  const write = (name: string, data: string) => {
    const path = join(dir, name);
    writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const once = (prefix: string, extension: string, data: string) => {
    const name = `${prefix}-${createHash("sha256").update(data).digest("hex").slice(0, 12)}.${extension}`;
    if (!existsSync(join(dir, name))) write(name, data);
    return name;
  };
  const log = (entry: object) => appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  let requests = 0;
  return {
    ...fallback,
    async generate(system: string, messages: readonly Message[], tools: readonly Tool[]) {
      if (!tools.some(({ name }) => name === planTool)) return fallback.generate(system, messages, tools);
      if (requests === 0) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (readdirSync(dir).some((name) => exchangeFile.test(name))) {
          throw new Error(`External brain directory ${dir} holds an earlier run's requests or replies`);
        }
      }
      const request = ++requests;
      const id = String(request).padStart(4, "0");
      write(`${id}.request.json`, JSON.stringify({
        request, system: once("system", "md", system), tools: once("tools", "json", JSON.stringify(tools, null, 2)), messages,
      }, null, 2) + "\n");
      log({ request, event: "request", messages: messages.length });
      const started = Date.now();
      const replyPath = join(dir, `${id}.reply.json`);
      while (!existsSync(replyPath)) {
        if (Date.now() - started > options.timeoutMs) throw new Error(`External brain did not answer request ${request}`);
        await sleep(options.pollMs ?? 500);
      }
      const raw = readFileSync(replyPath, "utf8");
      log({ request, event: "reply", waitMs: Date.now() - started, bytes: Buffer.byteLength(raw) });
      let args: unknown;
      try {
        args = JSON.parse(raw);
      } catch {
        return { text: raw, model: "external" };
      }
      const call = isToolCall(args) && args.call !== planTool && tools.some(({ name }) => name === args.call)
        ? { name: args.call, args: args.args }
        : { name: planTool, args };
      return { calls: [{ id: `external_${request}`, ...call }], model: "external" };
    },
  };
}

function isToolCall(value: unknown): value is { call: string; args: unknown } {
  return typeof value === "object" && value !== null && typeof (value as { call?: unknown }).call === "string" && "args" in value;
}
