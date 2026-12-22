/** A failed Clerk call, as the Clerk hooks hand it over: one code up top, or the API's list of errors. */
export type ClerkFailure = {
  code?: string; message?: string; longMessage?: string;
  errors?: { code?: string; longMessage?: string; message?: string }[];
};

export const failureCode = (error: ClerkFailure) => error.errors?.[0]?.code ?? error.code;

const clerkReason = (error: ClerkFailure) => {
  const first = error.errors?.[0];
  return first?.longMessage ?? first?.message ?? error.longMessage ?? error.message ?? "";
};

/** The instance's minimum, which Clerk only states in its reason ("Passwords must be 15 characters or more."). */
function tooShortMessage(error: ClerkFailure) {
  const minimum = /\d+/.exec(clerkReason(error))?.[0];
  return minimum
    ? `La contraseña es muy corta: tiene que tener al menos ${minimum} caracteres.`
    : "La contraseña es muy corta. Probá con una más larga.";
}

export const isClerkFailure = (cause: unknown): cause is ClerkFailure =>
  typeof cause === "object" && cause !== null && Array.isArray((cause as ClerkFailure).errors);

/** What a Clerk error means for someone signing in, in the table's voice. */
export function signInMessage(error: ClerkFailure) {
  switch (failureCode(error)) {
    case "form_code_incorrect": return "Ese código no es. Revisá el último mail que te llegó.";
    case "verification_expired": return "El código venció. Pedí uno nuevo.";
    case "form_param_format_invalid": return "Ese mail no parece válido.";
    case "form_password_pwned": return "Esa contraseña apareció en una filtración. Elegí otra.";
    case "form_password_length_too_short": return tooShortMessage(error);
    case "form_password_not_strong_enough": return "La contraseña es muy fácil de adivinar. Probá con una más larga o menos predecible.";
    case "form_password_size_in_bytes_exceeded": return "La contraseña es demasiado larga. Acortala o sacale algunos símbolos.";
    case "too_many_requests": return "Demasiados intentos. Esperá un momento y probá de nuevo.";
    default: return clerkReason(error) || "No pudimos iniciar sesión. Probá de nuevo.";
  }
}

/** The password rules of a Clerk instance (`user_settings.password_settings` in its Frontend API environment). */
export type PasswordSettings = {
  min_length?: number; require_numbers?: boolean; require_uppercase?: boolean; require_lowercase?: boolean; require_special_char?: boolean;
};

/** Reads the instance's password rules, or nothing when its environment can't be reached. */
export async function loadPasswordSettings(frontendApi: string, fetchUrl: (url: string) => Promise<Response> = fetch) {
  try {
    const response = await fetchUrl(`https://${frontendApi}/v1/environment?_is_native=1`);
    if (!response.ok) return undefined;
    const environment = await response.json() as { user_settings?: { password_settings?: PasswordSettings } };
    return environment.user_settings?.password_settings;
  } catch {
    return undefined;
  }
}

const listed = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} y ${items.at(-1)}` : items[0];

/** What a new password must have, to finish "Elegí una contraseña …", or null when the instance asks nothing. */
export function passwordRule(settings: PasswordSettings | undefined) {
  if (!settings) return null;
  const needs = [
    settings.require_numbers && "un número",
    settings.require_uppercase && "una mayúscula",
    settings.require_lowercase && "una minúscula",
    settings.require_special_char && "un símbolo",
  ].filter((need): need is string => Boolean(need));
  const parts = [
    settings.min_length ? `de al menos ${settings.min_length} caracteres` : null,
    needs.length ? `con ${listed(needs)}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length ? parts.join(", ") : null;
}
