// Brain plans for held-out requests through the repo's own providers: `sol` (OpenAI medium) or `local <url> <model>`.
// usage: TOOLS=<tools.json> node gen-plans.mjs <requests.jsonl> <out.jsonl> sol <capUsd> | local <url> <model> | openrouter <model>
// requests: {id, source, messages: [{content: system}, {content: Brain request}]}
import { readFileSync, appendFileSync, existsSync } from "node:fs";
const root = new URL("../../..", import.meta.url).pathname;
const { openai, openaiCompatible, openrouter } = await import(`${root}/packages/brain/dist/src/providers.js`);
const { EvalBudget } = await import(`${root}/packages/brain/dist/src/request-budget.js`);
const [inPath, outPath, kind, a, b] = process.argv.slice(2);
const tools = JSON.parse(readFileSync(process.env.TOOLS, "utf8"));
const budget = new EvalBudget(kind === "sol" ? Number(a) : 50);
// A local server gets its own budget per request: EvalBudget halts every later request after one failure.
const makeModel = () => kind === "sol"
  ? openai(process.env.OPENAI_API_KEY, "gpt-6.2-sol", "medium", budget.intercept("brain", "gpt-6.2-sol"))
  : kind === "openrouter" ? openrouter(process.env.OPENROUTER_API_KEY, a, process.env.EFFORT || undefined)
  : openaiCompatible(a, b, "medium", new EvalBudget(50).local("brain", b), 1_800_000);
const model = makeModel();
const done = new Set(existsSync(outPath) ? readFileSync(outPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).id) : []);
const rows = readFileSync(inPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !done.has(r.id));
const conc = Number(process.env.CONC ?? 4);
let next = 0;
await Promise.all(Array.from({ length: conc }, async () => {
  while (next < rows.length) {
    const r = rows[next++];
    const t0 = Date.now();
    let reply, error;
    for (let attempt = 0; attempt < (kind === "local" ? 3 : 1) && !reply; attempt++) {
      error = undefined;
      try { reply = await (kind === "local" ? makeModel() : model).generate(r.messages[0].content, [{ role: "user", text: r.messages[1].content }], tools); }
      catch (e) { error = `${e?.message ?? e}${e?.cause ? ` (${e.cause?.message ?? e.cause})` : ""}`.slice(0, 300); }
    }
    const call = reply?.calls?.find((c) => c.name === "submit_turn_plan");
    appendFileSync(outPath, JSON.stringify({ id: r.id, source: r.source, ms: Date.now() - t0, error,
      plan: call ? { name: call.name, arguments: call.args } : null, text: reply?.text?.slice(0, 500), usage: reply?.usage }) + "\n");
    console.log(r.id, call ? "plan" : "NO PLAN", Date.now() - t0, "ms", error ?? "");
  }
}));
console.log("USD", budget.report().estimatedUsd.toFixed(4));
