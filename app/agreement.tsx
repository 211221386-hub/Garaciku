import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { Check } from 'lucide-react-native';
import { Button } from '@/components/Button';
import { AGREEMENT_TEXT } from '@/components/agreement-content';
import { Colors, Radius, Spacing, Typography } from '@/lib/theme';
import { createSession, getSession, clearSession } from '@/lib/auth';
import { getPostLoginRoute } from '@/lib/agreement';
import { apiClient } from '@/lib/api';

export default function AgreementScreen() {
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const acceptAgreement = async () => {
    if (!accepted || saving) return;
    setSaving(true);
    setErrorMessage('');
    try {
      const currentSession = getSession();
      if (!currentSession?.token) {
        clearSession();
        router.replace('/login');
        return;
      }

      const user = await apiClient.users.acceptAgreement();
      createSession(user, currentSession.token, currentSession.expiresAt);
      router.replace(getPostLoginRoute(user) as never);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Persetujuan gagal disimpan. Silakan coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const signOut = () => {
    clearSession();
    router.replace('/login');
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text style={styles.brand}>GARACIKU</Text>
          <Text style={styles.title}>Perjanjian Penggunaan</Text>
          <Text style={styles.subtitle}>Persetujuan diperlukan sebelum Anda dapat menggunakan aplikasi.</Text>
        </View>
        <View style={styles.document}>
          <Text selectable style={styles.agreement}>{AGREEMENT_TEXT}</Text>
          <TouchableOpacity
            style={styles.checkboxRow}
            onPress={() => setAccepted((value) => !value)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: accepted }}
          >
            <View style={[styles.checkbox, accepted && styles.checkboxChecked]}>
              {accepted ? <Check size={17} color={Colors.white} strokeWidth={3} /> : null}
            </View>
            <Text style={styles.checkboxLabel}>
              Saya telah membaca, memahami, dan menyetujui Perjanjian Penggunaan Aplikasi Garaciku, termasuk ketentuan pengumpulan data, tata tertib mengemudi, kondisi kendaraan investigasi, dan hak Admin untuk menolak atau membatalkan peminjaman, termasuk yang sedang berjalan.
            </Text>
          </TouchableOpacity>
          {errorMessage ? <Text accessibilityRole="alert" style={styles.error}>{errorMessage}</Text> : null}
          <Button
            label="Saya Setuju"
            onPress={() => { void acceptAgreement(); }}
            loading={saving}
            disabled={!accepted || saving}
            style={styles.acceptButton}
          />
          <TouchableOpacity onPress={signOut} disabled={saving} style={styles.signOutButton}>
            <Text style={styles.signOutText}>Tidak setuju? Keluar dari akun</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.background },
  content: { flexGrow: 1, alignItems: 'center', padding: Spacing.lg },
  header: { width: '100%', maxWidth: 820, padding: Spacing.lg, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, backgroundColor: Colors.primary },
  brand: { color: Colors.primarySoft, fontSize: Typography.sm, fontFamily: Typography.fontBold, marginBottom: Spacing.sm },
  title: { color: Colors.white, fontSize: Typography.xxl, fontFamily: Typography.fontBold },
  subtitle: { color: Colors.primarySoft, fontSize: Typography.sm, fontFamily: Typography.fontRegular, lineHeight: 21, marginTop: Spacing.xs },
  document: { width: '100%', maxWidth: 820, padding: Spacing.lg, marginBottom: Spacing.lg, backgroundColor: Colors.white, borderBottomLeftRadius: Radius.lg, borderBottomRightRadius: Radius.lg, borderWidth: 1, borderTopWidth: 0, borderColor: Colors.borderLight },
  agreement: { color: Colors.textPrimary, fontSize: Typography.sm, fontFamily: Typography.fontRegular, lineHeight: 22 },
  checkboxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginTop: Spacing.lg, padding: Spacing.md, borderRadius: Radius.md, backgroundColor: Colors.surfaceAlt },
  checkbox: { width: 24, height: 24, borderRadius: 5, borderWidth: 2, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.white },
  checkboxChecked: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  checkboxLabel: { flex: 1, color: Colors.textPrimary, fontSize: Typography.sm, fontFamily: Typography.fontMedium, lineHeight: 21 },
  error: { color: Colors.error, fontSize: Typography.sm, fontFamily: Typography.fontMedium, marginTop: Spacing.md },
  acceptButton: { marginTop: Spacing.md },
  signOutButton: { alignSelf: 'center', padding: Spacing.md },
  signOutText: { color: Colors.textSecondary, fontSize: Typography.sm, fontFamily: Typography.fontMedium },
});
