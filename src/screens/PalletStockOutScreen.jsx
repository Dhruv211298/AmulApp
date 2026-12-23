import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  TextInput,
  Image,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPostText } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import CodeScanModal from '../components/CodeScanModal';
import ScannerBoundary from '../components/ScannerBoundary';
import BrandLoader from '../components/BrandLoader';
import { ENDPOINTS } from '../config';

const QR_ICON = require('../assets/qr_scan.png');

const STOCKOUT_TIMEOUT = 10000;

// ---------------------------------------------------------------------------
// Stock Out — native port of the old /scan "stockout" page. A single-field,
// single-call screen: scan/enter a pallet and remove it from the warehouse
// (closes its open load, empties the pallet, frees its location). The endpoint
// returns a PLAIN human-readable string ("Success-…" / "Error-…").
// ---------------------------------------------------------------------------
const UPPER = s => String(s || '').toUpperCase();

const PalletStockOutScreen = () => {
  const [employeeId, setEmployeeId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [palletNo, setPalletNo] = useState('');
  const [err, setErrState] = useState(false);
  const [banner, setBanner] = useState(null);   // { kind: 'success'|'error', text }

  const [submitting, setSubmitting] = useState(false);
  const [scan, setScan] = useState(false);

  const palletRef = useRef(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [id, pc] = await Promise.all([getItem(KEYS.userId), getItem(KEYS.plantCode)]);
      if (!mounted) return;
      if (id) setEmployeeId(String(id).trim());
      if (pc) setPlantCode(String(pc).trim());
    })();
    return () => { mounted = false; };
  }, []);

  const ok = text => setBanner({ kind: 'success', text });
  const fail = text => setBanner({ kind: 'error', text });
  const popup = (msg, onOk) => Alert.alert('Stock Out', msg, [{ text: 'OK', onPress: onOk }]);

  // ---- Scan handling ------------------------------------------------------
  const onScanResult = useCallback(value => {
    setScan(false);
    const v = UPPER(value).trim();
    if (!v) return;
    setPalletNo(v);
    setErrState(false);
    setBanner(null);
  }, []);

  // ---- Submit -------------------------------------------------------------
  // Stock Out is destructive (empties the pallet, frees its location), so a
  // mis-scan shouldn't commit instantly: validate, then confirm by pallet name.
  const submit = () => {
    const p = UPPER(palletNo).trim();
    setBanner(null);

    if (!p) {
      setErrState(true);
      popup('Pallet No is required.', () => palletRef.current && palletRef.current.focus());
      return;
    }

    Alert.alert(
      'Confirm Stock Out',
      `Remove pallet ${p} from the warehouse?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => doSubmit(p) },
      ],
      { cancelable: true },
    );
  };

  const doSubmit = async p => {
    setSubmitting(true);
    try {
      const res = await apiPostText(
        ENDPOINTS.stockOut,
        { palletno: p, employee_id: employeeId, plant_code: plantCode },
        { timeoutMs: STOCKOUT_TIMEOUT },
      );
      const body = String(res || '').trim();
      if (/^success/i.test(body)) {
        // Server returns a full human-readable line — show it as-is, clear on OK.
        const msg = body.replace(/^success[\-:]?\s*/i, '').trim() || 'Pallet removed from warehouse.';
        setPalletNo('');
        setErrState(false);
        popup('\u2713 ' + msg, () => palletRef.current && palletRef.current.focus());
        return;
      }
      if (/^error/i.test(body)) {
        setErrState(true);
        popup(body.replace(/^error[\-:]?\s*/i, '').trim() || 'Could not remove the pallet.');
        return;
      }
      popup(body || 'Unexpected response.');
    } catch (e) {
      if (!(e && e.sessionExpired)) popup('Internet is not available.');
    } finally {
      setSubmitting(false);
    }
  };

  const bannerStyle =
    banner && banner.kind === 'error' ? styles.bannerErr : styles.bannerOk;

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Stock Out</Text>

            {banner ? (
              <View style={[styles.banner, bannerStyle]}>
                <Text style={styles.bannerText}>{banner.text}</Text>
              </View>
            ) : null}

            {/* Pallet No */}
            <Text style={styles.label}>Pallet No <Text style={styles.req}>*</Text></Text>
            <View style={styles.row}>
              <TextInput
                ref={palletRef}
                style={[styles.input, styles.rowInput, err && styles.inputErr]}
                value={palletNo}
                onChangeText={t => { setPalletNo(UPPER(t)); setErrState(false); setBanner(null); }}
                onSubmitEditing={submit}
                placeholder="Pallet number"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
              />
              <TouchableOpacity
                style={styles.scanBtn}
                onPress={() => setScan(true)}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Scan pallet number"
              >
                <Image source={QR_ICON} style={styles.qrImg} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              onPress={submit}
              disabled={submitting}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Submit stock out"
            >
              {submitting ? (
                <View style={styles.btnBusyRow}>
                  <ActivityIndicator color="#FFF" />
                  <Text style={styles.btnBusyText}>Removing…</Text>
                </View>
              ) : (
                <Text style={styles.submitBtnText}>Remove from Warehouse</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Standard branded full-screen loader */}
      {submitting ? <BrandLoader title="Stock Out" caption="Removing" /> : null}

      {/* Scanner */}
      {scan ? (
        <ScannerBoundary
          onClose={() => setScan(false)}
          message="The scanner couldn't start on this device. Please try again."
        >
          <CodeScanModal
            visible
            title="Scan Pallet No"
            onResult={onScanResult}
            onClose={() => setScan(false)}
          />
        </ScannerBoundary>
      ) : null}
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 16, paddingBottom: 120 },
  card: {
    backgroundColor: 'transparent',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 14,
  },

  banner: { borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, marginBottom: 14 },
  bannerOk: { backgroundColor: 'rgba(34,160,70,0.12)', borderWidth: 1, borderColor: 'rgba(34,160,70,0.5)' },
  bannerErr: { backgroundColor: 'rgba(227,0,27,0.10)', borderWidth: 1, borderColor: 'rgba(227,0,27,0.5)' },
  bannerText: { fontSize: 13.5, color: COLORS.darkText, fontWeight: '600', lineHeight: 19 },

  label: { fontSize: 13, color: COLORS.mediumText, fontWeight: '700', marginBottom: 7, marginTop: 4 },
  req: { color: COLORS.primaryRed },

  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 15,
    color: COLORS.darkText,
    minHeight: 48,
    marginBottom: 12,
  },
  inputErr: { borderColor: COLORS.primaryRed, borderWidth: 1.5 },

  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  rowInput: { flex: 1, marginBottom: 0 },

  scanBtn: {
    marginLeft: 8,
    width: 48,
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: COLORS.primaryRed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrImg: { width: 22, height: 22, tintColor: '#FFFFFF' },

  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 14,
    marginTop: 8,
  },
  submitBtnText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default PalletStockOutScreen;
