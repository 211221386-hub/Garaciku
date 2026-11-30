import { useEffect } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import { getSession, hasValidSession } from '@/lib/auth';
import { getPostLoginRoute } from '@/lib/agreement';
import { Colors } from '@/lib/theme';

export default function IndexRedirectScreen() {
  useEffect(() => {
    if (hasValidSession()) {
      const session = getSession();
      if (session) router.replace(getPostLoginRoute(session.user) as never);
      return;
    }

    router.replace('/login');
  }, []);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background }}>
      <ActivityIndicator size="large" color={Colors.primary} />
    </View>
  );
}
