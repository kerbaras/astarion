import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { clerkPublishableKey } from "./config";

/** The signed-in account on this phone; `configured` is false in a build without Clerk, which joins tables by link only. */
export type Account = {
  configured: boolean;
  loaded: boolean;
  signedIn: boolean;
  /** A fresh Clerk session token for the host, or null when signed out. */
  token: () => Promise<string | null>;
  signOut: () => Promise<void>;
};

const linkOnly: Account = { configured: false, loaded: true, signedIn: false, token: async () => null, signOut: async () => {} };
const AccountContext = createContext<Account>(linkOnly);

export const useAccount = () => useContext(AccountContext);

function ClerkAccount({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const account = useMemo<Account>(() => ({
    configured: true, loaded: isLoaded, signedIn: Boolean(isSignedIn), token: () => getToken(), signOut: () => signOut(),
  }), [isLoaded, isSignedIn, getToken, signOut]);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}

/** Loads Clerk when the build has a publishable key; the session lives in the OS keychain. */
export function AccountProvider({ children }: { children: ReactNode }) {
  if (!clerkPublishableKey) return children;
  return (
    <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
      <ClerkAccount>{children}</ClerkAccount>
    </ClerkProvider>
  );
}
