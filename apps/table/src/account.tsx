import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { ClerkProvider, UserButton, useAuth } from "@clerk/react";
import { esUY } from "@clerk/localizations";

/** The signed-in account on this device; `configured` is false on a host without Clerk, where tables open by link only. */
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

/** The publishable key the host writes into the page, so one build serves any Clerk instance. */
export const clerkKey = () => document.querySelector<HTMLMetaElement>('meta[name="astarion-clerk-key"]')?.content || undefined;

/** Clerk's components in the Mesa's colours and type: dark ground, ink primary, round fields, named social buttons. */
export const clerkAppearance = {
  options: { socialButtonsVariant: "blockButton" as const },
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
  elements: {
    cardBox: { boxShadow: "none", border: "1px solid #30363d", width: "100%" }, rootBox: { width: "100%" },
    dividerLine: { background: "#30363d" },
    otpCodeFieldInput: { background: "#0d1117", "&:not(:focus)": { boxShadow: "0 0 0 1px #30363d" } },
  },
};

function ClerkAccount({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const account = useMemo<Account>(() => ({
    configured: true, loaded: isLoaded, signedIn: Boolean(isSignedIn),
    token: () => getToken(),
    signOut: () => signOut(),
  }), [isLoaded, isSignedIn, getToken, signOut]);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}

/** Loads Clerk when the host configured it; otherwise the Mesa works by table link alone. */
export function AccountProvider({ children }: { children: ReactNode }) {
  const publishableKey = clerkKey();
  if (!publishableKey) return children;
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance} localization={esUY} telemetry={false}>
      <ClerkAccount>{children}</ClerkAccount>
    </ClerkProvider>
  );
}

/**
 * Clerk's own account button: the player's avatar, which opens their profile and settings and signs them out.
 * Nothing on a host without accounts, or before the player signs in. With the name, the avatar leads, like a row.
 */
export function AccountButton({ showName }: { showName?: boolean }) {
  const { configured, signedIn } = useAccount();
  if (!configured || !signedIn) return null;
  return <UserButton showName={showName} appearance={showName ? { elements: { userButtonBox: { flexDirection: "row-reverse" } } } : undefined} />;
}
