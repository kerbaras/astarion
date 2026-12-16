import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

function savedEnv(path: string) {
  try {
    return parseEnv(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`No se pudo leer ${path}.`);
  }
}

export function hostDefaults(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const path = join(home, ".astarion", "host.env");
  const values = savedEnv(path);
  return { path: values ? path : undefined, values: { ...values, ...env } };
}

export function hostLangfuseEnv(env: NodeJS.ProcessEnv = process.env, home = homedir()): NodeJS.ProcessEnv {
  if ([env.LANGFUSE_HOST, env.LANGFUSE_PUBLIC_KEY, env.LANGFUSE_SECRET_KEY].some((value) => value !== undefined)) {
    return env;
  }
  const file = savedEnv(join(home, ".astarion", "langfuse.env"));
  if (file?.LANGFUSE_INIT_PROJECT_PUBLIC_KEY === undefined && file?.LANGFUSE_INIT_PROJECT_SECRET_KEY === undefined) return env;
  return {
    ...env,
    LANGFUSE_HOST: "http://127.0.0.1:3000",
    LANGFUSE_PUBLIC_KEY: file.LANGFUSE_INIT_PROJECT_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: file.LANGFUSE_INIT_PROJECT_SECRET_KEY,
  };
}

export function newHostLog(home = homedir()) {
  const dir = join(home, ".local", "state", "astarion-demo");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(dir, `demo-${stamp}-${randomUUID().slice(0, 8)}.jsonl`);
  closeSync(openSync(path, "wx", 0o600));
  return path;
}
