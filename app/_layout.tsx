import { useEffect } from 'react';
import { router, Stack, usePathname, SplashScreen } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { useFrameworkReady } from '@/hooks/useFrameworkReady';
import { clearSession, getSession } from '@/lib/auth';
import { hasAcceptedAgreement } from '@/lib/agreement';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  useFrameworkReady();
  const pathname = usePathname();

  const [fontsLoaded, fontError] = useFonts({
    'PlusJakartaSans-Regular': PlusJakartaSans_400Regular,
    'PlusJakartaSans-Medium': PlusJakartaSans_500Medium,
    'PlusJakartaSans-SemiBold': PlusJakartaSans_600SemiBold,
    'PlusJakartaSans-Bold': PlusJakartaSans_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    const checkSession = () => {
      const isPublicRoute = pathname === '/' || pathname === '/login' || pathname === '/forgot-password';
      const session = getSession();
      const isFirstLoginRoute = pathname === '/first-login';
      const isAgreementRoute = pathname === '/agreement';
      if (!isPublicRoute && !session) {
        clearSession();
        router.replace('/login');
        return;
      }
      if (!session) return;
      if (session.user.must_reset_password) {
        if (!isFirstLoginRoute) router.replace('/first-login' as never);
      } else if (!hasAcceptedAgreement(session.user)) {
        if (!isAgreementRoute) router.replace('/agreement' as never);
      } else if (isFirstLoginRoute || isAgreementRoute || pathname === '/' || pathname === '/login' || pathname === '/forgot-password') {
        router.replace('/(tabs)');
      }
    };

    checkSession();
    const interval = setInterval(checkSession, 1000);
    return () => clearInterval(interval);
  }, [pathname]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="login" options={{ headerShown: false }} />
        <Stack.Screen name="forgot-password" options={{ headerShown: false }} />
        <Stack.Screen name="first-login" options={{ headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="agreement" options={{ headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="dashboard" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="car/[id]" options={{ headerShown: false, animation: 'slide_from_right' }} />
        <Stack.Screen name="car/edit/[id]" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="car/add" options={{ headerShown: false, presentation: 'modal' }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="light" />
    </>
  );
}
