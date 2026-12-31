// Tab 3: Account (OTP login, 14d session, 1mo/3mo payment, referral +7/+7, subtitle prefs).

import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MCC_THEME } from '@/constants/mcc-theme';
import { useApp } from '@/context/app-context';
import { APP_CONFIG } from '@/lib/config';

export default function AccountScreen() {
  const {
    authState,
    prefs,
    loadingAuth,
    refreshAuth,
    requestOtp,
    verifyOtp,
    clearPendingOtp,
    logout,
    applyReferral,
    updatePrefs,
  } = useApp();

  const [email, setEmail] = useState(authState.pendingOtp?.email || '');
  const [code, setCode] = useState('');
  const [authMsg, setAuthMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const [selectedPlanId, setSelectedPlanId] = useState<string>('pro_quarterly');
  const [payMsg, setPayMsg] = useState('');
  const [refCode, setRefCode] = useState('');
  const [refMsg, setRefMsg] = useState('');

  useEffect(() => {
    if (authState.pendingOtp?.email && !email) {
      setEmail(authState.pendingOtp.email);
    }
    const left = Math.ceil(((Number(authState.pendingOtp?.resendUntil) || 0) - Date.now()) / 1000);
    if (left > 0) setCooldown(left);
  }, [authState.pendingOtp, email]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown(c => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const activePlan = APP_CONFIG.plans.find(p => p.id === selectedPlanId) || APP_CONFIG.plans[0];
  const profile = authState.profile;
  const otpStep = Boolean(authState.pendingOtp?.email);

  const formatQuota = () => {
    if (!profile) return '';
    if (profile.mode === 'paid') {
      const hrs = Math.max(
        0,
        ((Number(profile.quota_seconds_month) || 180000) - (Number(profile.seconds_used_month) || 0)) / 3600
      ).toFixed(1);
      const until = profile.paid_until ? new Date(profile.paid_until).toLocaleDateString('mn-MN') : '';
      return `Pro идэвхтэй (${until} хүртэл) · Квот: ${hrs} цаг · Солих: ${profile.switches_left ?? 3}`;
    }
    const min = Math.max(
      0,
      Math.ceil(((Number(profile.trial_seconds_limit) || 5400) - (Number(profile.trial_seconds_used) || 0)) / 60)
    );
    return `Туршилт · ${min} мин үлдсэн`;
  };

  const handleCopy = async (text: string, label: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    Alert.alert('Хууллаа', `${label} хуулагдлаа.`);
  };

  const handleSendOtp = async () => {
    const clean = email.trim();
    if (!clean) return;
    setBusy(true);
    setAuthMsg('Код илгээж байна…');
    try {
      const res = await requestOtp(clean);
      setCooldown(Number(res.resend_after_seconds) || 60);
      setAuthMsg(`${clean} хаяг руу 6 оронтой код илгээлээ.`);
    } catch (e) {
      setAuthMsg(e instanceof Error ? e.message : 'Код илгээж чадсангүй.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    const cleanEmail = email.trim();
    const cleanCode = code.trim();
    if (!cleanEmail || !cleanCode) return;
    setBusy(true);
    setAuthMsg('Шалгаж байна…');
    try {
      await verifyOtp(cleanEmail, cleanCode);
      setCode('');
      setAuthMsg('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e) {
      setAuthMsg(e instanceof Error ? e.message : 'Код буруу байна.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckPayment = async () => {
    setBusy(true);
    setPayMsg('Төлбөр шалгаж байна…');
    try {
      const next = await refreshAuth();
      setPayMsg(
        next.profile?.mode === 'paid'
          ? 'Баяр хүргэе! Таны Pro эрх идэвхжсэн байна.'
          : 'Хараахан баталгаажаагүй байна. Шилжүүлгээс хойш 1–2 минут хүлээгээд дахин шалгана уу.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleApplyRef = async () => {
    if (!refCode.trim()) return;
    setBusy(true);
    try {
      await applyReferral(refCode.trim());
      setRefCode('');
      setRefMsg('✓ Урилгын код холбогдлоо!');
    } catch (e) {
      setRefMsg(e instanceof Error ? e.message : 'Урилгын код идэвхжүүлж чадсангүй.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={styles.title}>Бүртгэл</Text>
          <Pressable onPress={() => router.back()} style={styles.btnGhost}>
            <Text style={styles.btnGhostText}>Хаах</Text>
          </Pressable>
        </View>

        {loadingAuth ? (
          <ActivityIndicator color={MCC_THEME.accent} style={{ marginVertical: 16 }} />
        ) : !authState.loggedIn || !profile ? (
          <View style={styles.card}>
            <View style={styles.trialBanner}>
              <Text style={styles.trialText}>
                Шинэ хэрэглэгч бүрд <Text style={{ fontWeight: '800' }}>72 цаг + 90 минутын</Text> үнэгүй
                туршилт дагалдана.
              </Text>
            </View>

            {!otpStep ? (
              <>
                <Text style={styles.label}>Имэйл хаяг</Text>
                <View style={styles.row}>
                  <TextInput
                    value={email}
                    onChangeText={setEmail}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    placeholder="name@gmail.com"
                    placeholderTextColor={MCC_THEME.muted}
                    style={styles.input}
                  />
                  <Pressable disabled={busy} onPress={handleSendOtp} style={styles.btnPrimary}>
                    <Text style={styles.btnPrimaryText}>Код авах</Text>
                  </Pressable>
                </View>
                <Text style={styles.hint}>Нууц үг шаардлагагүй. 6 оронтой код имэйлээр илгээнэ.</Text>
              </>
            ) : (
              <>
                <Text style={styles.label}>6 оронтой нэвтрэх код ({authState.pendingOtp?.email})</Text>
                <View style={styles.row}>
                  <TextInput
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    placeholder="123456"
                    placeholderTextColor={MCC_THEME.muted}
                    style={[styles.input, { letterSpacing: 4, textAlign: 'center', fontWeight: '700' }]}
                  />
                  <Pressable disabled={busy} onPress={handleVerifyOtp} style={styles.btnPrimary}>
                    <Text style={styles.btnPrimaryText}>Нэвтрэх</Text>
                  </Pressable>
                </View>
                <View style={styles.otpLinks}>
                  <Pressable disabled={busy || cooldown > 0} onPress={handleSendOtp}>
                    <Text style={[styles.link, cooldown > 0 && { color: MCC_THEME.muted }]}>
                      {cooldown > 0 ? `Дахин авах (${cooldown}с)` : 'Дахин код авах'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      clearPendingOtp();
                      setCode('');
                      setAuthMsg('');
                    }}>
                    <Text style={styles.link}>Имэйл солих</Text>
                  </Pressable>
                </View>
              </>
            )}

            {authMsg ? <Text style={styles.msg}>{authMsg}</Text> : null}
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <View style={styles.profileRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.profEmail} selectable>
                    {profile.email}
                  </Text>
                  <Text style={styles.hint}>{formatQuota()}</Text>
                </View>
                <Pressable onPress={logout} style={styles.btnGhost}>
                  <Text style={styles.btnGhostText}>Гарах</Text>
                </Pressable>
              </View>
            </View>

            {/* Plan Picker */}
            <View style={styles.planRow}>
              {APP_CONFIG.plans.map(pl => {
                const selected = pl.id === selectedPlanId;
                return (
                  <Pressable
                    key={pl.id}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setSelectedPlanId(pl.id);
                    }}
                    style={[styles.planCard, selected && styles.planCardActive]}>
                    {pl.badge ? (
                      <View style={styles.badge}>
                        <Text style={styles.badgeText}>{pl.badge}</Text>
                      </View>
                    ) : null}
                    <Text style={styles.planLabel}>{pl.label}</Text>
                    <Text style={styles.planPrice}>{pl.priceMnt.toLocaleString('en-US')}₮</Text>
                    <Text style={styles.hint}>{pl.days} хоног</Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Payment Steps */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>
                1. Данс руу {activePlan.priceMnt.toLocaleString('en-US')}₮ шилжүүлэх
              </Text>
              {APP_CONFIG.bankAccounts.map(b => (
                <View key={b.account} style={styles.bankItem}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bankName}>
                      {b.bankName} · {b.shortAccount}
                    </Text>
                    <Text style={styles.bankAcc} selectable>
                      {b.account}
                    </Text>
                  </View>
                  <Pressable onPress={() => handleCopy(b.account, b.bankName)} style={styles.btnSecondary}>
                    <Text style={styles.btnSecondaryText}>Хуулах</Text>
                  </Pressable>
                </View>
              ))}

              <Text style={[styles.cardTitle, { marginTop: 10 }]}>2. Гүйлгээний утга дээр кодоо бичих</Text>
              <View style={styles.row}>
                <View style={styles.codeBox}>
                  <Text style={styles.codeText} selectable>
                    {profile.license_code || 'EXT-XXXXXX'}
                  </Text>
                </View>
                <Pressable
                  onPress={() => handleCopy(profile.license_code || '', 'Төлбөрийн код')}
                  style={styles.btnSecondary}>
                  <Text style={styles.btnSecondaryText}>Хуулах</Text>
                </Pressable>
              </View>

              <Text style={[styles.cardTitle, { marginTop: 10 }]}>3. Баталгаажуулах</Text>
              <Pressable disabled={busy} onPress={handleCheckPayment} style={[styles.btnPrimary, { alignItems: 'center' }]}>
                <Text style={styles.btnPrimaryText}>Төлбөр шалгах</Text>
              </Pressable>
              <Text style={styles.hint}>
                {payMsg || 'Шилжүүлснээс хойш 1–2 минутын дараа автоматаар идэвхжинэ.'}
              </Text>

              <Pressable onPress={() => Linking.openURL(APP_CONFIG.supportUrl)} style={{ marginTop: 8 }}>
                <Text style={styles.link}>Утга буруу бичсэн үү? Холбогдох ↗</Text>
              </Pressable>
            </View>

            {/* Referral */}
            <View style={[styles.card, { borderColor: 'rgba(99, 226, 216, 0.35)' }]}>
              <Text style={styles.cardTitle}>Найзаа уриад +{APP_CONFIG.referralBonusDays} хоног үнэгүй</Text>
              <Text style={styles.hint}>Найз чинь эхний төлбөрөө хийвэл хоёуланд нь +7 хоног нэмэгдэнэ.</Text>
              {profile.referred_by ? (
                <Text style={styles.msg}>
                  ✓ {profile.referred_by} код холбогдсон.
                  {profile.referral_rewarded ? ' (+7 хоног орсон)' : ' (Анхны төлбөрөөр +7 хоног)'}
                </Text>
              ) : (
                <View style={[styles.row, { marginTop: 6 }]}>
                  <TextInput
                    value={refCode}
                    onChangeText={setRefCode}
                    autoCapitalize="characters"
                    placeholder="Найзын код (EXT-XXXXXX)"
                    placeholderTextColor={MCC_THEME.muted}
                    style={styles.input}
                  />
                  <Pressable disabled={busy} onPress={handleApplyRef} style={styles.btnSecondary}>
                    <Text style={styles.btnSecondaryText}>Ашиглах</Text>
                  </Pressable>
                </View>
              )}
              {refMsg ? <Text style={styles.msg}>{refMsg}</Text> : null}
            </View>
          </>
        )}

        {/* Subtitle Settings */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Хадмалын тохиргоо</Text>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Хадмал харуулах</Text>
            <Switch
              value={prefs.enabled}
              onValueChange={v => updatePrefs({ enabled: v })}
              trackColor={{ false: '#23364d', true: MCC_THEME.accentStrong }}
            />
          </View>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Эх хадмалтай хамт (EN + MN)</Text>
            <Switch
              value={prefs.bilingual}
              onValueChange={v => updatePrefs({ bilingual: v })}
              trackColor={{ false: '#23364d', true: MCC_THEME.accentStrong }}
            />
          </View>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Видео нээмэгц шууд орчуулах</Text>
            <Switch
              value={prefs.autoTranslate}
              onValueChange={v => updatePrefs({ autoTranslate: v })}
              trackColor={{ false: '#23364d', true: MCC_THEME.accentStrong }}
            />
          </View>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Үсгийн хэмжээ ({prefs.fontSize}px)</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => updatePrefs({ fontSize: Math.max(13, prefs.fontSize - 2) })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>-</Text>
              </Pressable>
              <Pressable
                onPress={() => updatePrefs({ fontSize: Math.min(30, prefs.fontSize + 2) })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Босоо байрлал ({prefs.bottomOffset}%)</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => updatePrefs({ bottomOffset: Math.max(4, prefs.bottomOffset - 2) })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>-</Text>
              </Pressable>
              <Pressable
                onPress={() => updatePrefs({ bottomOffset: Math.min(38, prefs.bottomOffset + 2) })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.settingRow}>
            <Text style={styles.settingLabel}>Хугацааны зөрүү ({prefs.syncOffset.toFixed(1)}с)</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => updatePrefs({ syncOffset: Math.round((prefs.syncOffset - 0.5) * 10) / 10 })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>-</Text>
              </Pressable>
              <Pressable
                onPress={() => updatePrefs({ syncOffset: Math.round((prefs.syncOffset + 0.5) * 10) / 10 })}
                style={styles.stepBtn}>
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: MCC_THEME.bg },
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  title: { color: MCC_THEME.text, fontSize: 22, fontWeight: '800', marginBottom: 2 },
  card: {
    backgroundColor: MCC_THEME.surface,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: MCC_THEME.border,
    padding: 14,
    gap: 8,
  },
  trialBanner: {
    padding: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(25, 163, 160, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(99, 226, 216, 0.35)',
  },
  trialText: { color: '#d8f8f5', fontSize: 12.5, lineHeight: 18 },
  label: { color: '#c7d9ec', fontSize: 12, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: {
    flex: 1,
    height: 40,
    backgroundColor: MCC_THEME.bg,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: MCC_THEME.borderStrong,
    color: MCC_THEME.text,
    paddingHorizontal: 11,
    fontSize: 14,
  },
  hint: { color: MCC_THEME.muted, fontSize: 11.5, lineHeight: 16 },
  msg: { color: MCC_THEME.accent, fontSize: 12, fontWeight: '600' },
  link: { color: MCC_THEME.accent, fontSize: 12.5, fontWeight: '600' },
  otpLinks: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  profEmail: { color: MCC_THEME.text, fontSize: 14, fontWeight: '700' },
  planRow: { flexDirection: 'row', gap: 10 },
  planCard: {
    flex: 1,
    position: 'relative',
    backgroundColor: MCC_THEME.surface,
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: MCC_THEME.border,
    padding: 12,
    gap: 2,
  },
  planCardActive: {
    backgroundColor: 'rgba(25, 163, 160, 0.14)',
    borderColor: MCC_THEME.accent,
  },
  badge: {
    position: 'absolute',
    top: -8,
    right: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: MCC_THEME.accentStrong,
  },
  badgeText: { color: '#fff', fontSize: 9, fontWeight: '800' },
  planLabel: { color: MCC_THEME.text, fontSize: 12.5, fontWeight: '700' },
  planPrice: { color: MCC_THEME.accent, fontSize: 18, fontWeight: '800' },
  cardTitle: { color: MCC_THEME.text, fontSize: 13.5, fontWeight: '700' },
  bankItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
    borderRadius: 9,
    backgroundColor: MCC_THEME.bg,
    borderWidth: 1,
    borderColor: MCC_THEME.border,
  },
  bankName: { color: '#b7d2eb', fontSize: 11.5, fontWeight: '700' },
  bankAcc: { color: MCC_THEME.text, fontSize: 12, marginTop: 2, fontVariant: ['tabular-nums'] },
  codeBox: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: MCC_THEME.bg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(99, 226, 216, 0.6)',
    alignItems: 'center',
  },
  codeText: { color: MCC_THEME.accent, fontSize: 16, fontWeight: '800', letterSpacing: 1.2 },
  btnPrimary: {
    backgroundColor: MCC_THEME.accentStrong,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 9,
    borderCurve: 'continuous',
  },
  btnPrimaryText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  btnSecondary: {
    backgroundColor: MCC_THEME.surface2,
    borderWidth: 1,
    borderColor: MCC_THEME.borderStrong,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 9,
    borderCurve: 'continuous',
  },
  btnSecondaryText: { color: MCC_THEME.text, fontSize: 12.5, fontWeight: '600' },
  btnGhost: {
    borderWidth: 1,
    borderColor: MCC_THEME.border,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
  },
  btnGhostText: { color: '#cfe0f2', fontSize: 12, fontWeight: '600' },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  settingLabel: { color: '#d7e6f5', fontSize: 13.5, fontWeight: '500' },
  stepper: { flexDirection: 'row', gap: 6 },
  stepBtn: {
    width: 34,
    height: 30,
    borderRadius: 8,
    backgroundColor: MCC_THEME.surface2,
    borderWidth: 1,
    borderColor: MCC_THEME.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: { color: MCC_THEME.accent, fontSize: 17, fontWeight: '800' },
});
