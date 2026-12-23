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

const LOOKUP_TIMEOUT = 10000;  // pallet lookup — should be fast
const SUBMIT_TIMEOUT = 25000;  // final save — allow more time on a weak network

// ---------------------------------------------------------------------------
// Pallet Position Entry — native port of the old /scan "Pallet Position" page.
// Assigns a physical warehouse LOCATION to a pallet that is already loaded
// (status "Open", not yet placed). The operator scans/enters the pallet; the
// server returns its material / batch / qty / remark (read-only), then the
// operator scans/enters the bin and submits. Both endpoints return PLAIN TEXT.
// ---------------------------------------------------------------------------
const UPPER = s => String(s || '').toUpperCase();

// Remark sanitization — same "secure textarea" rule as Pallet Stock Entry.
// Capped at 30 characters: all three pallet pages append into the SAME shared
// vc_remarks column (stock | position | out), so each contribution is kept
// short. '|' is in the blocked set, so a typed note can never contain the
// separator used to join the stages.
const REMARK_MAX = 30;
const REMARK_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemark = text =>
  String(text || '')
    .replace(/[\r\n]+/g, '')
    .replace(REMARK_BLOCKED, '')
    .slice(0, REMARK_MAX);

const PalletPositionEntryScreen = () => {
  const [employeeId, setEmployeeId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [palletNo, setPalletNo] = useState('');
  const [skuCode, setSkuCode] = useState('');   // read-only (from lookup)
  const [batchNo, setBatchNo] = useState('');   // read-only (from lookup)
  const [quantity, setQuantity] = useState(''); // read-only (from lookup)
  const [location, setLocation] = useState('');
  const [existingRemark, setExistingRemark] = useState(''); // note already on the pallet (read-only)
  const [remark, setRemark] = useState('');                 // new note to APPEND

  // Gate: Submit is only allowed once a pallet has been looked up successfully.
  const [palletLoaded, setPalletLoaded] = useState(false);

  const [errs, setErrs] = useState({});
  const [banner, setBanner] = useState(null);   // { kind: 'info'|'success'|'error', text }

  const [loading, setLoading] = useState(false);     // pallet lookup overlay
  const [submitting, setSubmitting] = useState(false);

  // Scanner: { target: 'pallet' | 'location', title }
  const [scan, setScan] = useState(null);

  const palletRef = useRef(null);
  const locationRef = useRef(null);
  const remarkRef = useRef(null);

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

  const clearErr = name => setErrs(prev => (prev[name] ? { ...prev, [name]: false } : prev));
  const setErr = name => setErrs(prev => ({ ...prev, [name]: true }));

  const info = text => setBanner({ kind: 'info', text });
  const fail = text => setBanner({ kind: 'error', text });

  const clearLookup = () => {
    setPalletLoaded(false);
    setSkuCode('');
    setBatchNo('');
    setQuantity('');
    setExistingRemark('');
    setRemark('');
  };

  const resetAll = () => {
    setPalletNo('');
    setLocation('');
    clearLookup();
    setErrs({});
  };

  // ---- STEP 1: look up the loaded/unplaced pallet -------------------------
  const lookupPallet = useCallback(
    async pallet => {
      const p = UPPER(pallet).trim();
      if (!p) return;
      clearLookup();                 // drop anything from a previous pallet
      setLoading(true);
      try {
        const res = await apiPostText(
          ENDPOINTS.palletSearch,
          { palletno: p, employee_id: employeeId, plant_code: plantCode },
          { timeoutMs: LOOKUP_TIMEOUT },
        );
        const body = String(res || '').trim();
        if (body === '' || /^error/i.test(body)) {
          setErr('pallet');
          fail(body.replace(/^error[:\-]?\s*/i, '').trim() || 'Filled Pallet not found.');
          palletRef.current && palletRef.current.focus();
          return;
        }
        // "<pallet>|<material>|<batch>|<qty>|<remark>"
        const parts = body.split('|');
        if (parts.length < 4) {
          setErr('pallet');
          fail('Filled Pallet not found.');
          return;
        }
        setSkuCode(UPPER(parts[1] || ''));
        setBatchNo(UPPER(parts[2] || ''));
        setQuantity(String(parts[3] || ''));
        // The remark may itself contain '|' (appended across stages), so take
        // EVERYTHING after the 4th field, not just parts[4]. Shown read-only;
        // the editable box below holds only the NEW note to append.
        setExistingRemark(parts.slice(4).join('|').trim());
        setRemark('');
        setPalletLoaded(true);
        clearErr('pallet');
        info('Pallet loaded — scan or enter the location.');
        locationRef.current && locationRef.current.focus();
      } catch (e) {
        if (!(e && e.sessionExpired)) fail('Internet is not available.');
      } finally {
        setLoading(false);
      }
    },
    [employeeId, plantCode],
  );

  // ---- Scan handling ------------------------------------------------------
  const openScan = target =>
    setScan({ target, title: target === 'pallet' ? 'Scan Pallet No' : 'Scan Location' });

  const onScanResult = useCallback(
    value => {
      const v = UPPER(value).trim();
      const target = scan && scan.target;
      setScan(null);
      if (!v) return;
      if (target === 'pallet') {
        setPalletNo(v);
        clearErr('pallet');
        setBanner(null);
        lookupPallet(v);
      } else if (target === 'location') {
        setLocation(v);
        clearErr('location');
        setBanner(null);
      }
    },
    [scan, lookupPallet],
  );

  // ---- STEP 2: save the location ------------------------------------------
  const popup = (msg, onOk) => Alert.alert('Pallet Position Entry', msg, [{ text: 'OK', onPress: onOk }]);

  const submit = async () => {
    const p = UPPER(palletNo).trim();
    const loc = UPPER(location).trim();

    setBanner(null);

    if (!p) { setErr('pallet'); popup('Pallet No is required.', () => palletRef.current && palletRef.current.focus()); return; }
    if (!palletLoaded) { setErr('pallet'); popup('Please enter a valid pallet first.', () => palletRef.current && palletRef.current.focus()); return; }
    if (!loc) { setErr('location'); popup('Location is required.', () => locationRef.current && locationRef.current.focus()); return; }

    setSubmitting(true);
    try {
      const res = await apiPostText(
        ENDPOINTS.savePalletLocation,
        {
          pallet_no: p,
          location_id: loc,                   // the bin LABEL; server resolves it
          remark: sanitizeRemark(remark).trim(),
          employee_id: employeeId,
          plant_code: plantCode,
        },
        { timeoutMs: SUBMIT_TIMEOUT },
      );
      const body = String(res || '').trim();
      if (/^success$/i.test(body)) {
        resetAll();
        popup('\u2713 Pallet positioned!', () => palletRef.current && palletRef.current.focus());
        return;
      }
      if (/^error/i.test(body)) {
        popup(body.replace(/^error[:\-]?\s*/i, '').trim() || 'Could not position the pallet.');
        return;
      }
      // Anything else — surface the raw body rather than hiding it.
      popup(body || 'Could not position the pallet.');
    } catch (e) {
      if (!(e && e.sessionExpired)) popup('Internet is not available.');
    } finally {
      setSubmitting(false);
    }
  };

  // ---- Small render helpers ----------------------------------------------
  const scanBtn = target => (
    <TouchableOpacity
      style={styles.scanBtn}
      onPress={() => openScan(target)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={target === 'pallet' ? 'Scan pallet number' : 'Scan location'}
    >
      <Image source={QR_ICON} style={styles.qrImg} />
    </TouchableOpacity>
  );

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
            <Text style={styles.cardTitle}>Pallet Position Entry</Text>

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
                style={[styles.input, styles.rowInput, errs.pallet && styles.inputErr]}
                value={palletNo}
                onChangeText={t => { setPalletNo(UPPER(t)); clearErr('pallet'); setBanner(null); clearLookup(); }}
                onBlur={() => palletNo.trim() && lookupPallet(palletNo)}
                onSubmitEditing={() => lookupPallet(palletNo)}
                placeholder="Pallet number"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="next"
              />
              {scanBtn('pallet')}
            </View>

            {/* SKU Code — read-only */}
            <Text style={styles.label}>SKU Code</Text>
            <TextInput
              style={[styles.input, styles.inputRO]}
              value={skuCode}
              editable={false}
              placeholder="From pallet"
              placeholderTextColor="#B6BBC4"
            />

            {/* Batch No — read-only */}
            <Text style={styles.label}>Batch No</Text>
            <TextInput
              style={[styles.input, styles.inputRO]}
              value={batchNo}
              editable={false}
              placeholder="From pallet"
              placeholderTextColor="#B6BBC4"
            />

            {/* Quantity — read-only */}
            <Text style={styles.label}>Quantity</Text>
            <TextInput
              style={[styles.input, styles.inputRO]}
              value={quantity}
              editable={false}
              placeholder="From pallet"
              placeholderTextColor="#B6BBC4"
            />

            {/* Location */}
            <Text style={styles.label}>Location <Text style={styles.req}>*</Text></Text>
            <View style={styles.row}>
              <TextInput
                ref={locationRef}
                style={[styles.input, styles.rowInput, errs.location && styles.inputErr]}
                value={location}
                onChangeText={t => { setLocation(UPPER(t)); clearErr('location'); setBanner(null); }}
                onSubmitEditing={submit}
                placeholder="Rack / bin location"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
              />
              {scanBtn('location')}
            </View>

            {/* Current remark on the pallet (read-only) — only if present */}
            {existingRemark ? (
              <>
                <Text style={styles.label}>Current Remark</Text>
                <TextInput
                  style={[styles.input, styles.inputRO, styles.textarea]}
                  value={existingRemark}
                  editable={false}
                  multiline
                  textAlignVertical="top"
                />
              </>
            ) : null}

            {/* New remark — APPENDED to the current one with "|" on save */}
            <Text style={styles.label}>{existingRemark ? 'Add Remark' : 'Remark'}</Text>
            <TextInput
              ref={remarkRef}
              style={[styles.input, styles.textarea]}
              value={remark}
              onChangeText={t => setRemark(sanitizeRemark(t))}
              placeholder={existingRemark ? 'Add a note (appended with |)' : 'Optional'}
              placeholderTextColor="#9AA0AA"
              maxLength={REMARK_MAX}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
              blurOnSubmit
              returnKeyType="done"
            />
            <Text
              style={[
                styles.counter,
                remark.length >= REMARK_MAX && styles.counterAtMax,
                remark.length >= REMARK_MAX * 0.9 && remark.length < REMARK_MAX && styles.counterWarn,
              ]}
            >
              {remark.length}/{REMARK_MAX}
            </Text>

            <TouchableOpacity
              style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              onPress={submit}
              disabled={submitting}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Submit pallet position"
            >
              {submitting ? (
                <View style={styles.btnBusyRow}>
                  <ActivityIndicator color="#FFF" />
                  <Text style={styles.btnBusyText}>Saving…</Text>
                </View>
              ) : (
                <Text style={styles.submitBtnText}>Submit Position</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Standard branded full-screen loader — lookup AND submit */}
      {(loading || submitting) ? (
        <BrandLoader
          title="Pallet Position Entry"
          caption={submitting ? 'Saving' : 'Checking'}
        />
      ) : null}

      {/* Scanner */}
      {scan ? (
        <ScannerBoundary
          onClose={() => setScan(null)}
          message="The scanner couldn't start on this device. Please try again."
        >
          <CodeScanModal
            visible
            title={scan.title}
            onResult={onScanResult}
            onClose={() => setScan(null)}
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
  inputRO: { backgroundColor: '#F2F3F5', color: COLORS.mediumText },
  textarea: { minHeight: 92, paddingTop: 12, paddingBottom: 12 },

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

  counter: {
    alignSelf: 'flex-end',
    marginTop: -6,
    marginBottom: 10,
    fontSize: 11.5,
    color: COLORS.muted,
    fontWeight: '600',
  },
  counterWarn: { color: '#E08A00' },
  counterAtMax: { color: COLORS.primaryRed },
});

export default PalletPositionEntryScreen;
