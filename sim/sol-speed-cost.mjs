import assert from "node:assert/strict";

export function rates(version, tier) {
  if (version === "terra") return [1, .05, 5];
  if (tier === "ultrafast") return version === "6.1" ? [12, .6, 60] : [6, .3, 30];
  if (tier === "priority" || tier === "fast") return [4, .2, 20];
  assert.ok(["default", "auto", null, undefined].includes(tier), `Unknown tier: ${tier}`);
  return [2, .1, 10];
}

export function estimate([input, cached, output], usage) {
  const details = usage.prompt_tokens_details;
  const cachedTokens = details?.cached_tokens ?? 0;
  const writes = details?.cache_write_tokens ?? 0;
  const longWrites = details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
  return ((usage.prompt_tokens - cachedTokens) * input + cachedTokens * cached
    + ((writes - longWrites) * .25 + longWrites * 1.5) * input + usage.completion_tokens * output) / 1e6;
}
