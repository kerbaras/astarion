import { useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useClerk, useSignIn, useSignUp } from "@clerk/expo";
import { useSSO } from "@clerk/expo/experimental";
import { Entrada, EntradaCiro } from "../design/Entrada";
import { color, space, type } from "../design/tokens";
import { Button, Field } from "../design/ui";
import { useAccount } from "./account";
import { failureCode, isClerkFailure, loadPasswordSettings, passwordRule, signInMessage } from "./clerk";
import type { PasswordSettings } from "./clerk";
import { GitHubMark, GoogleMark } from "./providers";

type Step = { flow: "sign-in" | "sign-up"; ask: "code" | "password" } | null;

/**
 * Sign-in with Google, GitHub or a code sent by email. A new address gets an account in the same steps, plus the
 * password the Clerk instance asks of new accounts.
 */
export function SignInEntry({ code, title, lead, onBack, onSignedIn }: {
  code: string; title: string; lead: string; onBack?: () => void; onSignedIn?: () => void;
}) {
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const { startSSOFlow } = useSSO();
  const { frontendApi } = useClerk();
  const [email, setEmail] = useState("");
  const [step, setStep] = useState<Step>(null);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [passwordSettings, setPasswordSettings] = useState<PasswordSettings>();

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError("");
    try {
      const failure = await action();
      if (failure) setError(failure);
    } catch (cause) {
      setError(isClerkFailure(cause) ? signInMessage(cause) : "No pudimos llegar al inicio de sesión. Revisá tu conexión.");
    } finally {
      setBusy(false);
    }
  };

  const withProvider = (strategy: "oauth_google" | "oauth_github") => run(async () => {
    const { createdSessionId, authSessionResult, signUp: created } = await startSSOFlow({ strategy });
    if (createdSessionId) onSignedIn?.();
    else if (authSessionResult?.type === "success" && created?.status === "missing_requirements") {
      return "Tu cuenta pide otro paso. Probá con tu mail.";
    }
    return null;
  });

  const send = () => run(async () => {
    const emailAddress = email.trim();
    const { error: signInError } = await signIn.emailCode.sendCode({ emailAddress });
    if (!signInError) {
      setStep({ flow: "sign-in", ask: "code" });
      return null;
    }
    if (failureCode(signInError) !== "form_identifier_not_found") return signInMessage(signInError);
    const created = await signUp.create({ emailAddress });
    const failure = created.error ?? (await signUp.verifications.sendEmailCode()).error;
    if (failure) return signInMessage(failure);
    setStep({ flow: "sign-up", ask: "code" });
    return null;
  });

  const finish = async (flow: typeof signIn | typeof signUp) => {
    if ((await flow.finalize()).error) return "No pudimos abrir tu sesión. Probá de nuevo.";
    onSignedIn?.();
    return null;
  };

  const verify = () => run(async () => {
    const code = otp.trim();
    if (step?.flow === "sign-up") {
      const { error: failure } = await signUp.verifications.verifyEmailCode({ code });
      if (failure) return signInMessage(failure);
      if (signUp.status === "complete") return finish(signUp);
      if (signUp.missingFields.includes("password")) {
        setPasswordSettings(await loadPasswordSettings(frontendApi));
        setStep({ flow: "sign-up", ask: "password" });
        return null;
      }
      return "Tu cuenta pide otro paso. Probá con Google o GitHub.";
    }
    const { error: failure } = await signIn.emailCode.verifyCode({ code });
    if (failure) return signInMessage(failure);
    if (signIn.status !== "complete") return "Tu cuenta pide otro paso. Probá con Google o GitHub.";
    return finish(signIn);
  });

  const choosePassword = () => run(async () => {
    const { error: failure } = await signUp.update({ password });
    if (failure) return signInMessage(failure);
    if (signUp.status !== "complete") return "Tu cuenta pide otro paso. Probá con Google o GitHub.";
    return finish(signUp);
  });

  const restart = () => {
    setStep(null);
    setOtp("");
    setPassword("");
    setError("");
  };

  const rule = passwordRule(passwordSettings);
  const shown = step?.ask === "password"
    ? `Tu mail quedó verificado. Elegí una contraseña ${rule ?? "para tu cuenta"}.`
    : step ? `Te mandamos un código a ${email.trim()}.` : lead;
  const primary = step?.ask === "password"
    ? { label: "Crear la cuenta", ready: password.length > 0, press: choosePassword }
    : step ? { label: "Entrar", ready: otp.trim().length >= 6, press: verify }
    : { label: "Mandarme un código", ready: email.includes("@"), press: send };

  return (
    <Entrada code={code} title={title} lead={error || shown}
      foot={(
        <>
          <Button large busy={busy} disabled={!primary.ready} onPress={() => void primary.press()}>{primary.label}</Button>
          {step
            ? <Button variant="link" onPress={restart}>Usar otro mail</Button>
            : onBack && <Button variant="link" onPress={onBack}>Volver</Button>}
        </>
      )}>
      <EntradaCiro state="Narrador" />
      {step?.ask === "password" ? (
        <Field key="password" label="Contraseña" value={password} onChangeText={setPassword}
          secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
          returnKeyType="go" onSubmitEditing={() => void choosePassword()} />
      ) : step ? (
        <Field key="code" label="Código" value={otp} onChangeText={setOtp} placeholder="123456" keyboardType="number-pad"
          autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} returnKeyType="go" onSubmitEditing={() => void verify()} />
      ) : (
        <>
          <View style={styles.providers}>
            <Button variant="outline" large disabled={busy} icon={<GoogleMark />} onPress={() => void withProvider("oauth_google")}>
              Continuar con Google
            </Button>
            <Button variant="outline" large disabled={busy} icon={<GitHubMark color={color.ink} />} onPress={() => void withProvider("oauth_github")}>
              Continuar con GitHub
            </Button>
          </View>
          <View style={styles.or}>
            <View style={styles.rule} />
            <Text style={[type.label, { color: color.ink2 }]}>o con tu mail</Text>
            <View style={styles.rule} />
          </View>
          <Field key="email" label="Tu mail" value={email} onChangeText={setEmail} placeholder="vos@ejemplo.com" keyboardType="email-address"
            autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" returnKeyType="go"
            onSubmitEditing={() => void send()} />
        </>
      )}
    </Entrada>
  );
}

/** With accounts configured, nothing in the app opens until the player signs in. */
export function RequireAccount({ children }: { children: ReactNode }) {
  const account = useAccount();
  if (!account.configured) return children;
  if (!account.loaded) return <Entrada code="Astarion" title="Entrando…" />;
  if (!account.signedIn) {
    return <SignInEntry code="Cuenta" title="Entrá a la mesa"
      lead="Iniciá sesión con Google, GitHub o tu mail para abrir una mesa o sumarte a la de tu grupo." />;
  }
  return children;
}

const styles = StyleSheet.create({
  providers: { gap: space[3] },
  or: { flexDirection: "row", alignItems: "center", gap: space[3] },
  rule: { flex: 1, height: 1, backgroundColor: color.rule },
});
