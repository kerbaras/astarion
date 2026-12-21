import { useState } from "react";
import { useSignIn, useSignUp } from "@clerk/expo";
import { Entrada, EntradaCiro } from "../design/Entrada";
import { Button, Field } from "../design/ui";

type ClerkFailure = { code?: string; message?: string; longMessage?: string; errors?: { code?: string; longMessage?: string; message?: string }[] };

const failureCode = (error: ClerkFailure) => error.errors?.[0]?.code ?? error.code;

/** What a Clerk error means for someone signing in with an email code, in the table's voice. */
export function signInMessage(error: ClerkFailure) {
  switch (failureCode(error)) {
    case "form_code_incorrect": return "Ese código no es. Revisá el último mail que te llegó.";
    case "verification_expired": return "El código venció. Pedí uno nuevo.";
    case "form_param_format_invalid": return "Ese mail no parece válido.";
    case "too_many_requests": return "Demasiados intentos. Esperá un momento y probá de nuevo.";
    default: return error.errors?.[0]?.longMessage ?? error.longMessage ?? "No pudimos iniciar sesión. Probá de nuevo.";
  }
}

/** Sign-in with a code sent by email: a new address gets an account in the same two steps. */
export function SignInEntry({ code, title, lead, onBack, onSignedIn }: {
  code: string; title: string; lead: string; onBack?: () => void; onSignedIn?: () => void;
}) {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<"sign-in" | "sign-up" | null>(null);
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (step: () => Promise<string | null>) => {
    setBusy(true);
    setError("");
    try {
      const failure = await step();
      if (failure) setError(failure);
    } catch {
      setError("No pudimos llegar al inicio de sesión. Revisá tu conexión.");
    } finally {
      setBusy(false);
    }
  };

  const send = () => run(async () => {
    const emailAddress = email.trim();
    const { error: signInError } = await signIn.emailCode.sendCode({ emailAddress });
    if (!signInError) {
      setSent("sign-in");
      return null;
    }
    if (failureCode(signInError) !== "form_identifier_not_found") return signInMessage(signInError);
    const created = await signUp.create({ emailAddress });
    const failure = created.error ?? (await signUp.verifications.sendEmailCode()).error;
    if (failure) return signInMessage(failure);
    setSent("sign-up");
    return null;
  });

  const verify = () => run(async () => {
    const code = otp.trim();
    const flow = sent === "sign-up" ? signUp : signIn;
    const { error: failure } = sent === "sign-up"
      ? await signUp.verifications.verifyEmailCode({ code })
      : await signIn.emailCode.verifyCode({ code });
    if (failure) return signInMessage(failure);
    if (flow.status !== "complete") return "Tu cuenta pide otro paso: iniciá sesión desde la web.";
    if ((await flow.finalize()).error) return "No pudimos abrir tu sesión. Probá de nuevo.";
    onSignedIn?.();
    return null;
  });

  return (
    <Entrada code={code} title={title} lead={error || (sent ? `Te mandamos un código a ${email.trim()}.` : lead)}
      foot={(
        <>
          <Button large busy={busy} disabled={sent ? otp.trim().length < 6 : !email.includes("@")} onPress={() => void (sent ? verify() : send())}>
            {sent ? "Entrar" : "Mandarme un código"}
          </Button>
          {sent
            ? <Button variant="link" onPress={() => { setSent(null); setOtp(""); setError(""); }}>Usar otro mail</Button>
            : onBack && <Button variant="link" onPress={onBack}>Volver</Button>}
        </>
      )}>
      <EntradaCiro state="Narrador" />
      {sent ? (
        <Field key="code" label="Código" value={otp} onChangeText={setOtp} placeholder="123456" keyboardType="number-pad"
          autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} returnKeyType="go" onSubmitEditing={() => void verify()} />
      ) : (
        <Field key="email" label="Tu mail" value={email} onChangeText={setEmail} placeholder="vos@ejemplo.com" keyboardType="email-address"
          autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" returnKeyType="go"
          onSubmitEditing={() => void send()} />
      )}
    </Entrada>
  );
}
