import { bareOrigin, privateOrigin } from "./network.js";

/** The upstream APIs the host calls for models, embeddings, speech and narration audio. */
export type Provider = "openai" | "openrouter" | "gemini" | "elevenlabs";

const directBaseUrls: Record<Provider, string> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  elevenlabs: "https://api.elevenlabs.io/v1",
};

/** LiteLLM's pass-through routes for each provider; `/elevenlabs` is declared in `deploy/gateway/config.yaml`. OpenAI uses
 * the dedicated route because LiteLLM's `/openai/v1/responses` resolves models itself instead of forwarding. */
const gatewayRoutes: Record<Provider, string> = {
  openai: "/openai_passthrough/v1",
  openrouter: "/openrouter/v1",
  gemini: "/gemini/v1beta",
  elevenlabs: "/elevenlabs/v1",
};

export type ProviderAccess = {
  /** Where the provider's API paths (`/chat/completions`, `/text-to-speech/…`) are appended. */
  baseUrl: string;
  /** The gateway's virtual key when routed, else the provider's own `<PROVIDER>_API_KEY`. */
  key: string | undefined;
  /** True when calls go through the LiteLLM gateway, which holds the provider keys itself. */
  viaGateway: boolean;
};

/**
 * The LiteLLM gateway origin from `ASTARION_GATEWAY_URL`, or undefined when calls go straight to each provider.
 * Plain HTTP is accepted only on a private network, so the gateway key never crosses the internet unencrypted.
 */
export function gatewayOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.ASTARION_GATEWAY_URL?.trim();
  if (!value) return;
  const origin = privateOrigin(value) ?? bareOrigin(value, ["https:"])?.origin;
  if (!origin) {
    throw new Error("ASTARION_GATEWAY_URL must be an HTTPS origin, or HTTP on a private network, with no path or credentials.");
  }
  if (!env.ASTARION_GATEWAY_KEY?.trim()) throw new Error("ASTARION_GATEWAY_URL requires ASTARION_GATEWAY_KEY.");
  return origin;
}

export function providerAccess(provider: Provider, env: NodeJS.ProcessEnv = process.env): ProviderAccess {
  const gateway = gatewayOrigin(env);
  if (gateway) return { baseUrl: `${gateway}${gatewayRoutes[provider]}`, key: env.ASTARION_GATEWAY_KEY!.trim(), viaGateway: true };
  return { baseUrl: directBaseUrls[provider], key: env[`${provider.toUpperCase()}_API_KEY`]?.trim() || undefined, viaGateway: false };
}

/**
 * Where a client holding `apiKey` for `provider` sends its calls, and the key to send: through a configured gateway
 * only the gateway's own key is accepted, whichever provider key the caller was given.
 */
export function providerEndpoint(provider: Provider, apiKey: string, env: NodeJS.ProcessEnv = process.env) {
  const { baseUrl, key, viaGateway } = providerAccess(provider, env);
  return { baseUrl, key: viaGateway ? key! : apiKey, viaGateway };
}

/** The variable a missing key is configured in, for error messages. */
export function providerKeyVariable(provider: Provider, env: NodeJS.ProcessEnv = process.env) {
  return gatewayOrigin(env) ? "ASTARION_GATEWAY_KEY" : `${provider.toUpperCase()}_API_KEY`;
}
