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

const LOOKUP_TIMEOUT = 10000;  // pallet / SKU lookups — should be fast
const SUBMIT_TIMEOUT = 25000;  // final save — allow more time on a weak network

// ---------------------------------------------------------------------------
// Pallet Stock Entry — native port of the old /scan "Pallet Stock In" page.
// Records a loaded pallet into the warehouse: pallet no + SKU + qty + batch
// (+ remark). Pallet and SKU are validated server-side as the operator moves
// through the form; location is assigned later on a separate screen, so it is
// sent empty. All three endpoints return PLAIN TEXT (not JSON).
// ---------------------------------------------------------------------------
const UPPER = s => String(s || '').toUpperCase();

// Remark sanitization — mirror the web "secure textarea": block the same
// unsafe characters and strip newlines as the user types (actual injection
// safety is the parameterised query server-side; this is data hygiene + a hard
// cap so nothing odd lands in reports/exports). Capped at 30 characters: all
// three pallet pages append into the SAME shared vc_remarks column (stock |
// position | out), so each stage's note is kept short. '|' is blocked so a
// typed note can never contain the separator used to join the stages.
const REMARK_MAX = 30;
const REMARK_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemark = text =>
  String(text || '')
    .replace(/[\r\n]+/g, '') // block Enter / pasted newlines
    .replace(REMARK_BLOCKED, '')
    .slice(0, REMARK_MAX);

const PalletStockEntryScreen = () => {
  const [employeeId, setEmployeeId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [palletNo, setPalletNo] = useState('');
  const [skuCode, setSkuCode] = useState('');
  const [quantity, setQuantity] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [remark, setRemark] = useState('');

  // Which fields are flagged red (name -> true).
  const [errs, setErrs] = useState({});
  // Status banner: { kind: 'info' | 'success' | 'error', text }
  const [banner, setBanner] = useState(null);

  const [loading, setLoading] = useState(false);   // SKU / pallet lookup overlay
  const [submitting, setSubmitting] = useState(false);

  // Scanner: { target: 'pallet' | 'sku', title }
  const [scan, setScan] = useState(null);

  const palletRef = useRef(null);
  const skuRef = useRef(null);
  const qtyRef = useRef(null);
  const batchRef = useRef(null);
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
  const ok = text => setBanner({ kind: 'success', text });
  const fail = text => setBanner({ kind: 'error', text });

  const resetAll = () => {
    setPalletNo('');
    setSkuCode('');
    setQuantity('');
    setBatchNo('');
    setRemark('');
    setErrs({});
  };

  // ---- A) PALLET VALIDATE -------------------------------------------------
  const validatePallet = useCallback(
    async pallet => {
      const p = UPPER(pallet).trim();
      if (!p) return false;
      setLoading(true);
      try {
        const res = await apiPostText(
          ENDPOINTS.palletValidate,
          { pallet: p, employee_id: employeeId, plant_code: plantCode },
          { timeoutMs: LOOKUP_TIMEOUT },
        );
        const body = String(res || '').trim();
        if (body === '') {
          setErr('pallet'); fail('Pallet not found.');
          palletRef.current && palletRef.current.focus();
          return false;
        }
        if (/already loaded/i.test(body)) {
          setErr('pallet'); fail(body);
          return false;
        }
        // "<PALLET>:0" -> OK
        clearErr('pallet'); info('Pallet OK. Scan or enter the SKU.');
        skuRef.current && skuRef.current.focus();
        return true;
      } catch (e) {
        if (!(e && e.sessionExpired)) fail('Internet is not available.');
        return false;
      } finally {
        setLoading(false);
      }
    },
    [employeeId, plantCode],
  );

  // ---- B) SKU LOOKUP ------------------------------------------------------
  const lookupSku = useCallback(
    async code => {
      const c = UPPER(code).trim();
      if (!c) return;
      // Clear dependent fields first.
      setQuantity('');
      setBatchNo('');
      setLoading(true);
      try {
        const res = await apiPostText(
          ENDPOINTS.skuCode,
          { code: c, employee_id: employeeId, plant_code: plantCode },
          { timeoutMs: LOOKUP_TIMEOUT },
        );
        const body = String(res || '').trim();
        if (body === '' || body.indexOf('-') === -1) {
          setErr('sku'); fail('SKU not found.');
          skuRef.current && skuRef.current.focus();
          return;
        }
        // "qty-batch-x-sapcode"
        const parts = body.split('-');
        const qty = (parts[0] || '').trim();
        const batch = UPPER((parts[1] || '').trim());
        const sap = UPPER((parts[3] || '').trim());
        clearErr('sku');
        setQuantity(qty);
        setBatchNo(batch);
        if (sap) setSkuCode(sap); // resolved SAP code
        info('SKU loaded. Check the quantity.');
        // Move to quantity, select-all so it can be overtyped.
        qtyRef.current && qtyRef.current.focus();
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
    setScan({ target, title: target === 'pallet' ? 'Scan Pallet No' : 'Scan SKU Code' });

  const onScanResult = useCallback(
    value => {
      const v = UPPER(value).trim();
      const target = scan && scan.target;
      setScan(null);
      if (!v) return;
      if (target === 'pallet') {
        setPalletNo(v);
        clearErr('pallet');
        validatePallet(v);
      } else if (target === 'sku') {
        setSkuCode(v);
        clearErr('sku');
        lookupSku(v);
      }
    },
    [scan, validatePallet, lookupSku],
  );

  // ---- Submit -------------------------------------------------------------
  // All SUBMIT feedback is shown as a popup Alert (the field lookups above keep
  // using the inline banner).
  const popup = (msg, onOk) => Alert.alert('Pallet Stock Entry', msg, [{ text: 'OK', onPress: onOk }]);

  const submit = async () => {
    const p = UPPER(palletNo).trim();
    const s = UPPER(skuCode).trim();
    const q = String(quantity).trim();
    const b = UPPER(batchNo).trim();

    setBanner(null); // clear any stale lookup banner before the popup flow

    if (!p) { setErr('pallet'); popup('Pallet No is required.', () => palletRef.current && palletRef.current.focus()); return; }
    if (!s) { setErr('sku'); popup('SKU Code is required.', () => skuRef.current && skuRef.current.focus()); return; }
    if (!q) { setErr('qty'); popup('Quantity is required.', () => qtyRef.current && qtyRef.current.focus()); return; }
    if (!/^\d+$/.test(q) || parseInt(q, 10) <= 0) { setErr('qty'); popup('Quantity must be a whole number greater than 0.', () => qtyRef.current && qtyRef.current.focus()); return; }
    if (!b) { setErr('batch'); popup('Batch No is required.', () => batchRef.current && batchRef.current.focus()); return; }

    setSubmitting(true);
    try {
      const res = await apiPostText(
        ENDPOINTS.stockIn,
        {
          pallet_no: p,
          sku_code: s,
          quantity: q,
          location: '', // assigned later on a separate screen
          batch_no: b,
          remark: sanitizeRemark(remark).trim(),
          employee_id: employeeId,
          plant_code: plantCode,
        },
        { timeoutMs: SUBMIT_TIMEOUT },
      );
      const body = String(res || '').trim();
      if (/^error-/i.test(body)) {
        popup(body.replace(/^error-/i, '').trim() || 'Could not save.');
        return;
      }
      // Success — clear and ready for the next pallet.
      resetAll();
      popup(body || 'Stock entry saved!', () => palletRef.current && palletRef.current.focus());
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
      accessibilityLabel={target === 'pallet' ? 'Scan pallet number' : 'Scan SKU code'}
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
            <Text style={styles.cardTitle}>Pallet Stock Entry</Text>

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
                onChangeText={t => { setPalletNo(UPPER(t)); clearErr('pallet'); setBanner(null); }}
                onBlur={() => palletNo.trim() && validatePallet(palletNo)}
                onSubmitEditing={() => validatePallet(palletNo)}
                placeholder="Pallet number"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="next"
              />
              {scanBtn('pallet')}
            </View>

            {/* SKU Code */}
            <Text style={styles.label}>SKU Code <Text style={styles.req}>*</Text></Text>
            <View style={styles.row}>
              <TextInput
                ref={skuRef}
                style={[styles.input, styles.rowInput, errs.sku && styles.inputErr]}
                value={skuCode}
                onChangeText={t => { setSkuCode(UPPER(t)); clearErr('sku'); setBanner(null); }}
                onBlur={() => skuCode.trim() && lookupSku(skuCode)}
                onSubmitEditing={() => lookupSku(skuCode)}
                placeholder="SKU / barcode"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="next"
              />
              {scanBtn('sku')}
            </View>

            {/* Quantity */}
            <Text style={styles.label}>Quantity <Text style={styles.req}>*</Text></Text>
            <TextInput
              ref={qtyRef}
              style={[styles.input, errs.qty && styles.inputErr]}
              value={quantity}
              onChangeText={t => { setQuantity(t); clearErr('qty'); }}
              placeholder="Quantity"
              placeholderTextColor="#9AA0AA"
              keyboardType="numeric"
              selectTextOnFocus
              returnKeyType="next"
              onSubmitEditing={() => batchRef.current && batchRef.current.focus()}
            />

            {/* Batch No */}
            <Text style={styles.label}>Batch No <Text style={styles.req}>*</Text></Text>
            <TextInput
              ref={batchRef}
              style={[styles.input, errs.batch && styles.inputErr]}
              value={batchNo}
              onChangeText={t => { setBatchNo(UPPER(t)); clearErr('batch'); }}
              placeholder="Batch number"
              placeholderTextColor="#9AA0AA"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="next"
              onSubmitEditing={() => remarkRef.current && remarkRef.current.focus()}
            />

            {/* Remark */}
            <Text style={styles.label}>Remark</Text>
            <TextInput
              ref={remarkRef}
              style={[styles.input, styles.textarea]}
              value={remark}
              onChangeText={t => setRemark(sanitizeRemark(t))}
              placeholder="Optional"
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
              accessibilityLabel="Submit pallet stock entry"
            >
              {submitting ? (
                <View style={styles.btnBusyRow}>
                  <ActivityIndicator color="#FFF" />
                  <Text style={styles.btnBusyText}>Saving…</Text>
                </View>
              ) : (
                <Text style={styles.submitBtnText}>Submit Stock Entry</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Standard branded full-screen loader — lookups AND submit */}
      {(loading || submitting) ? (
        <BrandLoader
          title="Pallet Stock Entry"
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

export default PalletStockEntryScreen;
