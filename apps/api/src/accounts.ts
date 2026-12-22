import { verifyToken } from "@clerk/backend";

export type Account = { id: string };

/** Clerk sign-in: the key the web table loads Clerk with, its Frontend API host, and session-token verification. */
export type Accounts = {
  publishableKey: string;
  frontendApi: string;
  verify(token: string): Promise<Account | undefined>;
};

/** The Frontend API host a publishable key names (`pk_live_<base64 of "clerk.example.com$">`). */
export function clerkFrontendApi(publishableKey: string) {
  const encoded = /^pk_(?:test|live)_([A-Za-z0-9+/]+={0,2})$/.exec(publishableKey)?.[1];
  const host = encoded && Buffer.from(encoded, "base64").toString("utf8");
  if (!host || !/^[a-z0-9.-]+\$$/.test(host)) throw new Error("CLERK_PUBLISHABLE_KEY no es una clave publicable de Clerk.");
  return host.slice(0, -1);
}

/**
 * Verifies Clerk session tokens, networkless with `jwtKey` (the instance's PEM public key) or with the JWKS fetched once
 * with `secretKey`. A browser token's `azp` must be one of `authorizedParties`; native apps send no origin, so their tokens carry
 * no `azp` and are accepted (Clerk's own `authorizedParties` check would reject them).
 */
export function clerkAccounts({ publishableKey, secretKey, jwtKey, authorizedParties }: {
  publishableKey: string; secretKey?: string; jwtKey?: string; authorizedParties?: string[];
}): Accounts {
  if (!secretKey && !jwtKey) throw new Error("Clerk necesita CLERK_SECRET_KEY o CLERK_JWT_KEY para verificar sesiones.");
  return {
    publishableKey,
    frontendApi: clerkFrontendApi(publishableKey),
    async verify(token) {
      try {
        const { sub, azp } = await verifyToken(token, { secretKey, jwtKey });
        if (azp && authorizedParties && !authorizedParties.includes(azp)) return undefined;
        return { id: sub };
      } catch {
        return undefined;
      }
    },
  };
}

/** Reads Clerk from the environment; a host without CLERK_PUBLISHABLE_KEY keeps link-only tables. */
export function accountsFromEnv(env: NodeJS.ProcessEnv, publicOrigin?: string) {
  const publishableKey = env.CLERK_PUBLISHABLE_KEY?.trim();
  if (!publishableKey) return undefined;
  return clerkAccounts({
    publishableKey,
    secretKey: env.CLERK_SECRET_KEY?.trim() || undefined,
    jwtKey: env.CLERK_JWT_KEY?.trim() || undefined,
    authorizedParties: publicOrigin ? [publicOrigin] : undefined,
  });
}
