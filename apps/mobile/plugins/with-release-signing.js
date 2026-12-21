const { withAppBuildGradle } = require("expo/config-plugins");

/**
 * Signs Android release builds with the upload key named by the ASTARION_UPLOAD_* Gradle properties
 * (`ORG_GRADLE_PROJECT_ASTARION_UPLOAD_STORE_FILE` and friends), so the keystore and its password stay out of the repo.
 * Without them a release build keeps Expo's debug signing, as `expo run:android --variant release` expects.
 */
const releaseSigningConfig = `
        release {
            if (findProperty('ASTARION_UPLOAD_STORE_FILE')) {
                storeFile file(findProperty('ASTARION_UPLOAD_STORE_FILE'))
                storePassword findProperty('ASTARION_UPLOAD_STORE_PASSWORD')
                keyAlias findProperty('ASTARION_UPLOAD_KEY_ALIAS')
                keyPassword findProperty('ASTARION_UPLOAD_KEY_PASSWORD')
            }
        }`;

function addReleaseSigning(buildGradle) {
  if (buildGradle.includes("ASTARION_UPLOAD_STORE_FILE")) return buildGradle;
  const signingConfigs = /(signingConfigs\s*\{[\s\S]*?keyPassword 'android'\s*\n\s*\})/;
  const releaseUsesDebug = /(release\s*\{[^}]*?)signingConfig signingConfigs\.debug/;
  if (!signingConfigs.test(buildGradle) || !releaseUsesDebug.test(buildGradle)) {
    throw new Error("with-release-signing: android/app/build.gradle no longer matches the Expo template");
  }
  return buildGradle
    .replace(signingConfigs, `$1${releaseSigningConfig}`)
    .replace(
      releaseUsesDebug,
      "$1signingConfig findProperty('ASTARION_UPLOAD_STORE_FILE') ? signingConfigs.release : signingConfigs.debug",
    );
}

module.exports = (config) =>
  withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = addReleaseSigning(mod.modResults.contents);
    return mod;
  });
module.exports.addReleaseSigning = addReleaseSigning;
