import { describe, expect, it } from "vitest";
import { signInMessage } from "../src/account/clerk-errors";

/** The error Clerk's Frontend API returns for a 12-character password on an instance that asks for 15. */
const tooShort = (message: string) => ({
  errors: [{ code: "form_password_length_too_short", message, longMessage: message }],
});

describe("signInMessage", () => {
  it("states the minimum Clerk asks for when a password is too short", () => {
    expect(signInMessage(tooShort("Passwords must be 15 characters or more.")))
      .toBe("La contraseña es muy corta: tiene que tener al menos 15 caracteres.");
    expect(signInMessage(tooShort("Passwords must be 6 characters or more.")))
      .toBe("La contraseña es muy corta: tiene que tener al menos 6 caracteres.");
  });

  it("names no minimum when Clerk's error does not give one", () => {
    expect(signInMessage(tooShort("Password is too short."))).toBe("La contraseña es muy corta. Probá con una más larga.");
  });

  it("explains Clerk's other password rejections in Spanish", () => {
    const failure = (code: string) => ({ errors: [{ code, message: "Password rejected.", longMessage: "Password rejected." }] });
    expect(signInMessage(failure("form_password_not_strong_enough")))
      .toBe("La contraseña es muy fácil de adivinar. Probá con una más larga o menos predecible.");
    expect(signInMessage(failure("form_password_size_in_bytes_exceeded")))
      .toBe("La contraseña es demasiado larga. Acortala o sacale algunos símbolos.");
  });
});
