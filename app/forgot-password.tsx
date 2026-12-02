import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { router } from 'expo-router';
import { apiClient } from '@/lib/api';
import { Colors, Radius, Spacing, Typography } from '@/lib/theme';

type ResetStage = 'request' | 'verify' | 'complete';

export default function ForgotPasswordScreen() {
  const [stage, setStage] = useState<ResetStage>('request');
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const requestCode = async () => {
    setErrorMessage('');
    if (!username.trim()) {
      setErrorMessage('Username wajib diisi.');
      return;
    }

    setLoading(true);
    try {
      const responseMessage = await apiClient.users.requestPasswordReset(username.trim());
      setUsername(username.trim());
      setMessage(responseMessage);
      setStage('verify');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Kode reset tidak dapat dikirim saat ini.');
    } finally {
      setLoading(false);
    }
  };

  const completeReset = async () => {
    setErrorMessage('');
    if (!/^\d{6}$/.test(code)) {
      setErrorMessage('Masukkan kode reset 6 angka.');
      return;
    }
    if (password.length < 8 || password.length > 128) {
      setErrorMessage('Password baru harus terdiri dari 8 sampai 128 karakter.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Konfirmasi password tidak cocok.');
      return;
    }

    setLoading(true);
    try {
      await apiClient.users.completePasswordReset(username, code, password);
      setMessage('Password berhasil direset. Silakan masuk dengan password baru.');
      setStage('complete');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Reset password tidak berhasil. Periksa kode dan coba lagi.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={styles.brand}>GARACI</Text>
          <Text style={styles.title}>Lupa password?</Text>
          <Text style={styles.subtitle}>
            {stage === 'request'
              ? 'Masukkan username. Jika akun memiliki email terdaftar, kode reset akan dikirim ke email tersebut.'
              : stage === 'verify'
                ? 'Masukkan kode 6 angka dari email dan password baru Anda.'
                : 'Password Anda sudah diperbarui.'}
          </Text>

          {stage !== 'complete' ? (
            <>
              <View style={styles.inputWrap}>
                <Text style={styles.label}>Username</Text>
                <TextInput
                  value={username}
                  onChangeText={setUsername}
                  placeholder="Masukkan username"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={stage === 'request'}
                  style={[styles.input, stage === 'verify' && styles.disabledInput]}
                />
              </View>

              {stage === 'verify' ? (
                <>
                  <Text style={styles.info}>{message}</Text>
                  <View style={styles.inputWrap}>
                    <Text style={styles.label}>Kode reset</Text>
                    <TextInput
                      value={code}
                      onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="6 angka"
                      keyboardType="number-pad"
                      maxLength={6}
                      style={styles.input}
                    />
                  </View>
                  <View style={styles.inputWrap}>
                    <Text style={styles.label}>Password baru</Text>
                    <TextInput
                      value={password}
                      onChangeText={setPassword}
                      placeholder="8 sampai 128 karakter"
                      secureTextEntry
                      style={styles.input}
                    />
                  </View>
                  <View style={styles.inputWrap}>
                    <Text style={styles.label}>Konfirmasi password baru</Text>
                    <TextInput
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      placeholder="Ulangi password baru"
                      secureTextEntry
                      style={styles.input}
                    />
                  </View>
                </>
              ) : null}
            </>
          ) : (
            <Text style={styles.info}>{message}</Text>
          )}

          {errorMessage ? <Text accessibilityRole="alert" style={styles.error}>{errorMessage}</Text> : null}

          {stage === 'request' ? (
            <TouchableOpacity style={[styles.button, loading && styles.buttonDisabled]} onPress={() => { void requestCode(); }} disabled={loading}>
              <Text style={styles.buttonText}>{loading ? 'Memproses...' : 'Kirim kode reset'}</Text>
            </TouchableOpacity>
          ) : stage === 'verify' ? (
            <>
              <TouchableOpacity style={[styles.button, loading && styles.buttonDisabled]} onPress={() => { void completeReset(); }} disabled={loading}>
                <Text style={styles.buttonText}>{loading ? 'Memproses...' : 'Reset password'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondaryButton} onPress={() => { void requestCode(); }} disabled={loading}>
                <Text style={styles.secondaryButtonText}>Kirim ulang kode</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.backButton}
                onPress={() => {
                  setStage('request');
                  setCode('');
                  setMessage('');
                  setErrorMessage('');
                }}
                disabled={loading}
              >
                <Text style={styles.backButtonText}>Ganti username</Text>
              </TouchableOpacity>
            </>
          ) : (
            <TouchableOpacity style={styles.button} onPress={() => router.replace('/login' as never)}>
              <Text style={styles.buttonText}>Kembali ke Login</Text>
            </TouchableOpacity>
          )}

          {stage !== 'complete' ? (
            <TouchableOpacity style={styles.backButton} onPress={() => router.replace('/login' as never)} disabled={loading}>
              <Text style={styles.backButtonText}>Kembali ke Login</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.primary, justifyContent: 'center' },
  content: { flexGrow: 1, justifyContent: 'center', padding: Spacing.lg },
  card: { width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: Colors.white, borderRadius: Radius.xl, padding: Spacing.xl },
  brand: { fontSize: Typography.sm, fontFamily: Typography.fontBold, color: Colors.primary, marginBottom: Spacing.sm },
  title: { fontSize: Typography.xxl, fontFamily: Typography.fontBold, color: Colors.textPrimary },
  subtitle: { fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textSecondary, lineHeight: 21, marginTop: Spacing.xs, marginBottom: Spacing.lg },
  inputWrap: { marginBottom: Spacing.md },
  label: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textSecondary, marginBottom: Spacing.xs },
  input: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, backgroundColor: Colors.surface, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, fontSize: Typography.base, fontFamily: Typography.fontRegular, color: Colors.textPrimary },
  disabledInput: { backgroundColor: Colors.surfaceAlt, color: Colors.textSecondary },
  info: { fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textSecondary, lineHeight: 21, marginBottom: Spacing.md },
  error: { color: Colors.error, fontSize: Typography.sm, fontFamily: Typography.fontMedium, marginBottom: Spacing.md },
  button: { backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: Spacing.md, alignItems: 'center', justifyContent: 'center' },
  buttonDisabled: { opacity: 0.65 },
  buttonText: { fontSize: Typography.base, fontFamily: Typography.fontSemiBold, color: Colors.white },
  secondaryButton: { alignItems: 'center', paddingTop: Spacing.md },
  secondaryButtonText: { fontSize: Typography.sm, fontFamily: Typography.fontSemiBold, color: Colors.primary },
  backButton: { alignItems: 'center', paddingTop: Spacing.md },
  backButtonText: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.primary },
});
