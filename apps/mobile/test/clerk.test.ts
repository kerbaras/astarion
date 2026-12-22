import { describe, expect, it } from "vitest";
import { loadPasswordSettings, passwordRule, signInMessage } from "../src/account/clerk";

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

describe("passwordRule", () => {
  it("states the instance's minimum length", () => {
    expect(passwordRule({ min_length: 15 })).toBe("de al menos 15 caracteres");
  });

  it("adds the characters the instance requires", () => {
    expect(passwordRule({ min_length: 8, require_numbers: true, require_uppercase: true, require_special_char: true }))
      .toBe("de al menos 8 caracteres, con un número, una mayúscula y un símbolo");
    expect(passwordRule({ require_lowercase: true })).toBe("con una minúscula");
  });

  it("says nothing when the instance sets no rule", () => {
    expect(passwordRule({ min_length: 0 })).toBeNull();
    expect(passwordRule(undefined)).toBeNull();
  });
});

describe("loadPasswordSettings", () => {
  it("reads the password settings from the Frontend API environment", async () => {
    const asked: string[] = [];
    const settings = await loadPasswordSettings("clerk.example.dev", async (url) => {
      asked.push(url);
      return new Response(JSON.stringify({ user_settings: { password_settings: { min_length: 15 } } }));
    });
    expect(asked).toEqual(["https://clerk.example.dev/v1/environment?_is_native=1"]);
    expect(settings).toEqual({ min_length: 15 });
  });

  it("gives nothing when the environment can't be read", async () => {
    expect(await loadPasswordSettings("clerk.example.dev", async () => new Response("", { status: 500 }))).toBeUndefined();
    expect(await loadPasswordSettings("clerk.example.dev", async () => { throw new Error("offline"); })).toBeUndefined();
  });
});
