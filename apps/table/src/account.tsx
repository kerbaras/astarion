import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { ClerkProvider, useAuth, useClerk } from "@clerk/react";
import { esUY } from "@clerk/localizations";

/** The signed-in account on this device; `configured` is false on a host without Clerk, where tables open by link only. */
export type Account = {
  configured: boolean;
  loaded: boolean;
  signedIn: boolean;
  /** A fresh Clerk session token for the host, or null when signed out. */
  token: () => Promise<string | null>;
  /** Opens Clerk's sign-in over the page; the account comes back to the page it was on. */
  signIn: () => void;
  signOut: () => Promise<void>;
};

const linkOnly: Account = { configured: false, loaded: true, signedIn: false, token: async () => null, signIn: () => {},
  signOut: async () => {} };
const AccountContext = createContext<Account>(linkOnly);

export const useAccount = () => useContext(AccountContext);

/** The publishable key the host writes into the page, so one build serves any Clerk instance. */
export const clerkKey = () => document.querySelector<HTMLMetaElement>('meta[name="astarion-clerk-key"]')?.content || undefined;

/** Clerk's components in the Mesa's colours and type: dark ground, ink primary, round fields. */
export const clerkAppearance = {
  variables: {
    colorPrimary: "#e6edf3",
    colorPrimaryForeground: "#0d1117",
    colorBackground: "#161b22",
    colorForeground: "#e6edf3",
    colorMutedForeground: "#9198a1",
    colorInput: "#0d1117",
    colorInputForeground: "#e6edf3",
    colorNeutral: "#e6edf3",
    colorBorder: "#30363d",
    colorDanger: "#ff7b72",
    colorRing: "#4493f8",
    fontFamily: '"Mona Sans", "Helvetica Neue", Arial, sans-serif',
    borderRadius: "14px",
  },
  elements: { cardBox: { boxShadow: "none", border: "1px solid #30363d", width: "100%" }, rootBox: { width: "100%" } },
};

function ClerkAccount({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const clerk = useClerk();
  const account = useMemo<Account>(() => ({
    configured: true, loaded: isLoaded, signedIn: Boolean(isSignedIn),
    token: () => getToken(),
    signIn: () => clerk.openSignIn({ withSignUp: true, forceRedirectUrl: location.href, signUpForceRedirectUrl: location.href }),
    signOut: () => signOut(),
  }), [isLoaded, isSignedIn, getToken, signOut, clerk]);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}

/** Loads Clerk when the host configured it; otherwise the Mesa works by table link alone. */
export function AccountProvider({ children }: { children: ReactNode }) {
  const publishableKey = clerkKey();
  if (!publishableKey) return children;
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance} localization={esUY}>
      <ClerkAccount>{children}</ClerkAccount>
    </ClerkProvider>
  );
}
