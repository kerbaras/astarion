/** Set at build time: the Clerk instance players sign in with, and the host where signed-in players open tables. */
export const clerkPublishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY || undefined;
export const hostOrigin = process.env.EXPO_PUBLIC_ASTARION_HOST?.replace(/\/+$/, "") || undefined;
