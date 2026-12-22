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

## Share with testers (Expo Go, no Apple account)

The app is published as an EAS Update on the `preview` channel of the `@matias-pierobon/astarion` Expo project, built against the production host. Testers install Expo Go and open `exp://u.expo.dev/720ebb01-bea2-4ffc-b9b3-68c1de3ce32a?channel-name=preview&runtime-version=1.0.0` (or its QR code; without `runtime-version` Expo Go asks for `exposdk:58.0.0` and finds no update); each publish replaces what the link serves. To publish, with `EXPO_TOKEN` set:

```sh
cd apps/mobile && EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=<key> EXPO_PUBLIC_ASTARION_HOST=https://api-production-4e177af8.up.railway.app \
  npx eas-cli update --branch preview --environment preview --platform ios --message "<what changed>"
```

## Checks

```sh
pnpm --filter @astarion/mobile typecheck
pnpm --filter @astarion/mobile lint
pnpm --filter @astarion/mobile test
```

## Release builds

`/ios` and `/android` are generated, not committed. From `apps/mobile`, regenerate them and put back the two scripts prebuild rewrites:

```sh
npx expo prebuild --clean && npm pkg set scripts.android="expo start --android" scripts.ios="expo start --ios"
```

Bump `version`, `ios.buildNumber` and `android.versionCode` in `app.json` for each release.

**Android.** Release builds are signed with the upload key named by four Gradle properties, kept out of the repo (e.g. in `~/.gradle/gradle.properties` or as `ORG_GRADLE_PROJECT_*` variables):

```properties
ASTARION_UPLOAD_STORE_FILE=/path/to/android-upload.p12
ASTARION_UPLOAD_STORE_PASSWORD=…
ASTARION_UPLOAD_KEY_ALIAS=astarion-upload
ASTARION_UPLOAD_KEY_PASSWORD=…
```

```sh
cd android && ./gradlew bundleRelease assembleRelease
```

gives the Play Store bundle (`app/build/outputs/bundle/release/app-release.aab`) and an installable APK (`app/build/outputs/apk/release/app-release.apk`). Without the properties a release build falls back to the debug key. Release builds refuse plain `http://` (`usesCleartextTraffic: false` in `app.json`, which also covers Android 7 and 8, where cleartext is otherwise allowed), so the table password and seat token never cross the network unencrypted: join with an `https://` host link. Only debug builds reach `http://` hosts such as the emulator one above.

**iOS.** Signing needs an Apple Developer team with an Apple Distribution certificate and an App Store provisioning profile for `com.kerbaras.astarion` in the keychain; then archive and export:

```sh
cd ios && xcodebuild -workspace Astarion.xcworkspace -scheme Astarion -configuration Release \
  -archivePath build/Astarion.xcarchive -destination generic/platform=iOS archive DEVELOPMENT_TEAM=<team id>
```

## Voice

When the host has an ElevenLabs key, Ciro's narration plays aloud (`expo-audio`) with subtitles that follow the voice; the speaker button in the header turns it off and on. When the host can transcribe (an OpenAI key), holding the mic button records the player's action and letting go sends what was said, as the web table does; a tap or a silent hold sends nothing. The microphone is only open while the button is held, and the OS asks for permission the first time.

Not in this version yet: handout lightbox.
