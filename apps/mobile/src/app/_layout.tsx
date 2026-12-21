import "../polyfills";
import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { MonaSans_400Regular, MonaSans_500Medium, MonaSans_600SemiBold } from "@expo-google-fonts/mona-sans";
import { GeistMono_400Regular, GeistMono_500Medium } from "@expo-google-fonts/geist-mono";
import { color } from "../design/tokens";
import { AccountProvider } from "../account/account";

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, failed] = useFonts({ MonaSans_400Regular, MonaSans_500Medium, MonaSans_600SemiBold, GeistMono_400Regular, GeistMono_500Medium });

  useEffect(() => {
    if (loaded || failed) void SplashScreen.hideAsync();
  }, [loaded, failed]);

  if (!loaded && !failed) return null;
  return (
    <AccountProvider>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.ground }, animation: "fade" }} />
      </SafeAreaProvider>
    </AccountProvider>
  );
}
