# Astarion mobile

The player's table as a native app for iOS and Android: one Expo (React Native) codebase. It speaks the same hosted protocol as `apps/table` and imports its protocol, reducer, hosted source, replay source, dice and roll helpers from `@astarion/table`, so both clients fold the same events the same way.

## Try it

With Node 22, from the repo root:

```sh
pnpm install && pnpm --filter @astarion/mobile start
```

Scan the QR code with Expo Go (App Store / Play Store) or press `a` for a running Android emulator.

- **Sumate a la mesa** takes the invitation a host prints (`pnpm dm host`), e.g. `https://…/p/<código>/`, also with `#seat=` or `#recovery=`. The phone must reach the host: use its public or tailnet URL; an Android emulator reaches a host on the same machine at `http://10.0.2.2:8787/p/<código>/`.
- `astarion://mesa?link=<enlace>` (in Expo Go `exp://<metro>/--/mesa?link=<enlace>`) opens a table directly.
- **Abrir una mesa** signs in with an emailed code and opens a table on the host. It shows only in builds made with `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` and `EXPO_PUBLIC_ASTARION_HOST` (the host's origin). A table a signed-in account opened asks for sign-in when its link is opened, and the account sits back down on any device.
- **Probar una partida grabada** replays *La Puerta del Musgo* with a practice Ciro, no host needed.

The seat and the table password are kept in the OS keychain (`expo-secure-store`), so reopening the link sits back down.

## Checks

```sh
pnpm --filter @astarion/mobile typecheck
pnpm --filter @astarion/mobile lint
pnpm --filter @astarion/mobile test
```

## Voice

When the host has an ElevenLabs key, Ciro's narration plays aloud (`expo-audio`) with subtitles that follow the voice; the speaker button in the header turns it off and on. When the host can transcribe (an OpenAI key), holding the mic button records the player's action and letting go sends what was said, as the web table does; a tap or a silent hold sends nothing. The microphone is only open while the button is held, and the OS asks for permission the first time.

Not in this version yet: handout lightbox.
