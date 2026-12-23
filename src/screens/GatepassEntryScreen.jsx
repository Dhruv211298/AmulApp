import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Image,
  ActivityIndicator,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';
import QrScanner from '../components/QrScanner';
import ScannerBoundary from '../components/ScannerBoundary';

const QR_ICON = require('../assets/qr_scan.png');
const SCAN_CODE_TYPES = ['qr', 'ean-13', 'ean-8', 'code-128', 'code-39', 'code-93'];

// Remarks sanitisation — identical to the Vehicle In / DIL pages.
const REMARKS_MAX = 50;
const REMARKS_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemarks = (text, maxLen) =>
  String(text || '')
    .replace(/[\r\n]+/g, '')
    .replace(REMARKS_BLOCKED, '')
    .slice(0, maxLen || REMARKS_MAX);

// Keep only digits and a single decimal point for the editable qty fields.
const sanitizeQty = text => {
  let s = String(text || '').replace(/[^0-9.]/g, '');
  const i = s.indexOf('.');
  if (i !== -1) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, '');
  return s;
};

const num = v => {
  const n = parseFloat(String(v == null ? '' : v));
  return isNaN(n) ? 0 : n;
};

// dd-mm-yyyy -> yyyy-mm-dd (for the server). Returns input unchanged if it does
// not match, so a malformed date never silently becomes something wrong.
const toYmd = ddmmyyyy => {
  const m = String(ddmmyyyy || '').match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(ddmmyyyy || '');
};

// Parse the gate-pass QR:
//   plantcode ## type ## gatepassno ## gatepassdate ## vendor ## vehicleno
//     ## itemDesc ## qty ## unit   (repeated per line)
// Returns null on anything malformed (caller shows "Invalid gate pass").
const parseGatePass = raw => {
  let s = String(raw || '').trim();
  if (!s) return null;
  // Empty trailing unit ("...##") would drop the last field on split — pad it.
  if (s.endsWith('##')) s = s + 'NM';

  const parts = s.split('##');
  if (parts.length < 6) return null; // header alone needs 6 fields

  const lineFields = parts.length - 6;
  if (lineFields <= 0 || lineFields % 3 !== 0) return null; // need whole lines
  const lineCount = lineFields / 3;

  const rawDate = parts[3] || '';
  const dateDisplay = rawDate.length > 0 ? rawDate.slice(0, -1) : rawDate; // strip 1 trailing char

  const head = {
    plantcode: (parts[0] || '').trim(),
    type: (parts[1] || '').trim(),           // "Returnable" | "Non-Returnable"
    gatepassno: (parts[2] || '').trim(),
    dateDisplay: dateDisplay.trim(),
    dateYmd: toYmd(dateDisplay.trim()),
    vendor: (parts[4] || '').trim(),
    vehicleno: (parts[5] || '').trim(),
  };
  if (!head.gatepassno) return null;

  const items = [];
  for (let i = 0; i < lineCount; i++) {
    const b = 6 + i * 3;
    items.push({
      srno: i + 1,
      desc: (parts[b] || '').trim(),
      qty: num(parts[b + 1]),
      unit: (parts[b + 2] || '').trim(),
    });
  }
  return { head, items };
};

const isReturnableType = t => /^returnable$/i.test(String(t || '').trim());

// Gatepass Entry — scan-first. The guard scans a QR that encodes the whole gate
// pass (header + all line items). A lookup decides the mode:
//   OUTWARD  — not yet in the system: verify each line's qty and post it.
//   INWARD   — a returnable pass coming back: record inward qty per line; the
//              pass closes automatically once everything is returned.
const GatepassEntryScreen = () => {
  const [head, setHead] = useState(null);   // parsed QR header (null = nothing scanned)
  const [lines, setLines] = useState([]);   // [{srno, desc, qty, unit, pending, entered}]
  const [mode, setMode] = useState('');     // '' | 'OUTWARD' | 'INWARD'
  const [remarks, setRemarks] = useState('');
  const [note, setNote] = useState('');     // inline blocked/invalid message

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);     // lookup in flight
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [sectionId, setSectionId] = useState('');
  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const lookupReqId = useRef(0);

  // Session context resolved once on mount. Section id is already held after
  // login (KEYS.sectionNo); "0" means none.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [uid, sec, dev] = await Promise.all([
        getItem(KEYS.userId),
        getItem(KEYS.sectionNo),
        getDeviceId(),
      ]);
      if (!alive) return;
      setLoginUserId((uid || '').trim());
      const s = (sec || '').toString().trim();
      setSectionId(s === '0' ? '' : s);
      setDeviceId((dev || '').toString().trim());
    })();
    return () => { alive = false; };
  }, []);

  const clearForm = useCallback(() => {
    setHead(null);
    setLines([]);
    setMode('');
    setRemarks('');
    setNote('');
  }, []);

  // Build the editable line list for a given mode (prefill the editable qty).
  const buildLines = (items, received, nextMode) => {
    const recMap = {};
    (received || []).forEach(r => { recMap[String(r.srno)] = num(r.qty); });
    return items.map(it => {
      if (nextMode === 'INWARD') {
        const got = recMap[String(it.srno)] || 0;
        const pending = Math.max(num(it.qty) - got, 0);
        return { ...it, pending, entered: String(pending) };
      }
      // OUTWARD — verified prefilled with the gate-pass qty.
      return { ...it, pending: num(it.qty), entered: String(num(it.qty)) };
    });
  };

  // ----- lookup + mode decision ------------------------------------------
  const lookupAndDecide = async parsed => {
    const reqId = ++lookupReqId.current;
    setIsLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.gatepassEntry, {
        rtype: 1,
        gatepassno: parsed.head.gatepassno,
      });
      if (reqId !== lookupReqId.current) return;

      const header = resp && resp.header ? resp.header : null;
      const received = resp && Array.isArray(resp.received) ? resp.received : [];
      const ret = isReturnableType(parsed.head.type);

      // No header anywhere -> brand-new OUTWARD gate pass.
      if (!header) {
        setMode('OUTWARD');
        setLines(buildLines(parsed.items, [], 'OUTWARD'));
        setNote('');
        return;
      }

      const status = String(header.gatepassstatus || '').trim().toUpperCase();
      const creator = String(header.creatorsectionno == null ? '' : header.creatorsectionno).trim();
      const mine = String(sectionId || '').trim();

      if (ret) {
        if (status === 'OPEN' && creator === mine) {
          setMode('INWARD');
          setLines(buildLines(parsed.items, received, 'INWARD'));
          setNote('');
        } else if (status !== 'OPEN') {
          blocked('Returnable Gatepass Is Closed');
        } else {
          blocked('Not Authorized For This Gatepass');
        }
      } else {
        blocked('Non-Returnable Gatepass Already Posted Earlier');
      }
    } catch (e) {
      if (reqId === lookupReqId.current && !(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
        clearForm();
      }
    } finally {
      if (reqId === lookupReqId.current) setIsLoading(false);
    }
  };

  // Blocked case: show the message and reset the form (header kept hidden).
  const blocked = msg => {
    setHead(null);
    setLines([]);
    setMode('');
    setRemarks('');
    setNote(msg);
  };

  const onQrScanned = async scannedValue => {
    setIsScannerOpen(false);
    const parsed = parseGatePass(scannedValue);
    if (!parsed) {
      setHead(null);
      setLines([]);
      setMode('');
      setNote('Invalid gate pass');
      return;
    }
    setHead(parsed.head);
    setLines([]);
    setMode('');
    setRemarks('');
    setNote('');
    await lookupAndDecide(parsed);
  };

  const setEntered = (srno, text) => {
    const v = sanitizeQty(text);
    setLines(prev => prev.map(l => (l.srno === srno ? { ...l, entered: v } : l)));
  };

  // ----- Submit -----------------------------------------------------------
  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!head || !mode) {
      return Alert.alert('Not Scanned', 'Gatepass Is Not Scanned');
    }

    // Per-line validation: entered must not exceed the ceiling for the mode.
    for (const l of lines) {
      const limit = mode === 'INWARD' ? l.pending : num(l.qty);
      if (num(l.entered) > limit) {
        return Alert.alert(
          'Invalid Quantity',
          mode === 'INWARD'
            ? 'Inward Qty Can Not be Greater Than Pending Qty'
            : 'Verified Qty Can Not be Greater Than Gatepass Qty',
        );
      }
    }

    setIsSubmitting(true);
    try {
      let fields;
      if (mode === 'OUTWARD') {
        const items = lines.map(l => ({
          lineitemno: l.srno,
          lineitemdesc: l.desc,
          qty: num(l.qty),
          unit: l.unit,
          verifiedqty: num(l.entered),
        }));
        fields = {
          rtype: 2,
          plantcode: head.plantcode,
          gatepasstype: head.type, // "Returnable" | "Non-Returnable"
          gatepassno: head.gatepassno,
          gatepassdate: head.dateYmd,
          vendorname: head.vendor,
          vehicleno: head.vehicleno,
          remarks: sanitizeRemarks(remarks.trim(), REMARKS_MAX),
          deviceid: deviceId,
          userid: loginUserId,
          sectionid: sectionId,
          items: JSON.stringify(items),
        };
      } else {
        const items = lines.map(l => ({
          lineitemno: l.srno,
          lineitemdesc: l.desc,
          qty: num(l.qty),
          unit: l.unit,
          inqty: num(l.entered),
        }));
        fields = {
          rtype: 3,
          gatepassno: head.gatepassno,
          deviceid: deviceId,
          userid: loginUserId,
          sectionid: sectionId,
          items: JSON.stringify(items),
        };
      }

      const resp = await apiPost(ENDPOINTS.gatepassEntry, fields);
      const ok = resp && String(resp.status) === 'ok';
      const msg = (resp && resp.message) || (ok ? 'Gatepass Data Submitted Successfully' : 'Something went wrong. Please try again.');
      if (ok) {
        Alert.alert('Success', msg, [{ text: 'OK', onPress: clearForm }]);
      } else {
        Alert.alert('Could not submit', msg);
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const canSubmit = !!head && !!mode && !isLoading && lines.length > 0;
  const editLabel = mode === 'INWARD' ? 'Qty (Inward)' : 'Qty (Verified)';

  const HEAD_ROWS = head
    ? [
        { label: 'Plant', value: head.plantcode },
        { label: 'Type', value: head.type },
        { label: 'Gatepass No', value: head.gatepassno },
        { label: 'Gatepass Date', value: head.dateDisplay },
        { label: 'Vendor', value: head.vendor },
        { label: 'Vehicle No', value: head.vehicleno },
      ]
    : [];

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          showsVerticalScrollIndicator={false}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          {/* Scan */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Gatepass QR Code Scan</Text>
            <Text style={styles.cardSub}>Scan the gate-pass QR to load the pass, then submit.</Text>
            <TouchableOpacity
              style={[styles.scanBtn, (isLoading || isSubmitting) && { opacity: 0.6 }]}
              onPress={() => setIsScannerOpen(true)}
              disabled={isLoading || isSubmitting}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Scan gate pass QR"
            >
              {isLoading ? (
                <View style={styles.scanBusyRow}>
                  <ActivityIndicator color="#FFFFFF" size="small" />
                  <Text style={styles.scanBtnText}>Checking…</Text>
                </View>
              ) : (
                <>
                  <Image source={QR_ICON} style={styles.qrImg} />
                  <Text style={styles.scanBtnText}>Scan Gatepass</Text>
                </>
              )}
            </TouchableOpacity>
            {note ? <Text style={styles.note}>{note}</Text> : null}
          </View>

          {/* Header (read-only) */}
          {head && mode ? (
            <View style={styles.card}>
              <View style={styles.modeRow}>
                <Text style={styles.cardTitle}>Gatepass Details</Text>
                <View style={[styles.badge, mode === 'INWARD' ? styles.badgeIn : styles.badgeOut]}>
                  <Text style={styles.badgeText}>{mode === 'INWARD' ? 'INWARD' : 'OUTWARD'}</Text>
                </View>
              </View>
              {HEAD_ROWS.map(r => (
                <View key={r.label} style={styles.kvRow}>
                  <Text style={styles.kvLabel}>{r.label}</Text>
                  <Text style={styles.kvValue}>
                    {r.value === null || r.value === undefined || r.value === '' ? '—' : String(r.value)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {/* Line items */}
          {head && mode && lines.length ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Line Items ({lines.length})</Text>

              {/* Header row */}
              <View style={[styles.tRow, styles.tHeadRow]}>
                <Text style={[styles.th, styles.cSr]}>Sr</Text>
                <Text style={[styles.th, styles.cDesc]}>Item</Text>
                <Text style={[styles.th, styles.cQty]}>{mode === 'INWARD' ? 'Pending' : 'Qty'}</Text>
                <Text style={[styles.th, styles.cUnit]}>Unit</Text>
                <Text style={[styles.th, styles.cEdit]}>{mode === 'INWARD' ? 'Inward' : 'Verified'}</Text>
              </View>

              {/* Data rows */}
              {lines.map(l => (
                <View key={l.srno} style={styles.tRow}>
                  <Text style={[styles.td, styles.cSr]}>{l.srno}</Text>
                  <Text style={[styles.td, styles.cDesc]}>{l.desc || '—'}</Text>
                  <Text style={[styles.td, styles.cQty]}>{mode === 'INWARD' ? l.pending : num(l.qty)}</Text>
                  <Text style={[styles.td, styles.cUnit]}>{l.unit || '—'}</Text>
                  <View style={styles.cEdit}>
                    <TextInput
                      style={styles.tInput}
                      value={l.entered}
                      onChangeText={t => setEntered(l.srno, t)}
                      keyboardType="decimal-pad"
                      placeholder="0"
                      placeholderTextColor="#9AA0AA"
                      textAlign="center"
                      accessibilityLabel={`${editLabel} for line ${l.srno}`}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : null}

          {/* Remarks (OUTWARD only) + Submit */}
          {head && mode ? (
            <View style={styles.card}>
              {mode === 'OUTWARD' ? (
                <>
                  <Text style={styles.label}>Remarks</Text>
                  <TextInput
                    style={[styles.input, styles.inputMultiline]}
                    value={remarks}
                    onChangeText={t => setRemarks(sanitizeRemarks(t, REMARKS_MAX))}
                    placeholder="Optional"
                    placeholderTextColor="#9AA0AA"
                    autoCapitalize="sentences"
                    multiline
                    maxLength={REMARKS_MAX}
                    accessibilityLabel="Remarks"
                  />
                  <Text
                    style={[
                      styles.counter,
                      remarks.length >= REMARKS_MAX && styles.counterDanger,
                      remarks.length >= REMARKS_MAX * 0.9 &&
                        remarks.length < REMARKS_MAX &&
                        styles.counterWarn,
                    ]}
                  >
                    {remarks.length} / {REMARKS_MAX}
                  </Text>
                </>
              ) : null}

              <TouchableOpacity
                style={[styles.button, (!canSubmit || isSubmitting) && { opacity: 0.6 }]}
                onPress={submit}
                disabled={!canSubmit || isSubmitting}
                activeOpacity={0.85}
              >
                {isSubmitting ? (
                  <View style={styles.btnBusyRow}>
                    <ActivityIndicator color="#FFFFFF" />
                    <Text style={styles.btnBusyText}>Submitting…</Text>
                  </View>
                ) : (
                  <Text style={styles.buttonText}>Submit</Text>
                )}
              </TouchableOpacity>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      {isScannerOpen && (
        <ScannerBoundary
          onClose={() => { setIsScannerOpen(false); clearForm(); }}
          message="The scanner couldn't start on this device. Please try again or contact IT support."
        >
          <QrScanner
            visible
            hint="Align the gate-pass QR within the frame"
            codeTypes={SCAN_CODE_TYPES}
            onClose={() => { setIsScannerOpen(false); clearForm(); }}
            onScanned={onQrScanned}
            onTimeout={() => {
              setIsScannerOpen(false);
              Alert.alert(MSG.SCAN_TIMEOUT.title, MSG.SCAN_TIMEOUT.message);
            }}
          />
        </ScannerBoundary>
      )}
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  // Generous bottom padding so the last table row / remarks can scroll clear of
  // the keyboard (with adjustResize on Android + keyboard insets on iOS).
  content: { padding: 12, paddingBottom: 160 },
  card: {
    backgroundColor: 'transparent',
    borderRadius: 14,
    padding: 13,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
    marginBottom: 10,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  cardSub: { color: COLORS.mediumText, fontSize: 12.5, marginBottom: 9, lineHeight: 16 },
  note: { color: COLORS.mediumText, fontSize: 12.5, marginTop: 8, fontStyle: 'italic' },

  modeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3, marginBottom: 6 },
  badgeOut: { backgroundColor: COLORS.primaryRed },
  badgeIn: { backgroundColor: '#1F7A3D' },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },

  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 12,
    height: 44,
  },
  scanBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15, marginLeft: 8 },
  scanBusyRow: { flexDirection: 'row', alignItems: 'center' },
  qrImg: { width: 19, height: 19, tintColor: '#FFFFFF' },

  kvRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  kvLabel: { color: COLORS.mediumText, fontSize: 13, flex: 1 },
  kvValue: { color: COLORS.darkText, fontSize: 13.5, fontWeight: '600', flex: 1.3, textAlign: 'right' },

  // Line-item table — every cell centre-justified.
  tRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  tHeadRow: { borderBottomWidth: 1.5, borderBottomColor: 'rgba(227,0,27,0.40)' },
  th: { fontSize: 11.5, fontWeight: '800', color: COLORS.muted, textAlign: 'center' },
  td: { fontSize: 12.5, color: COLORS.darkText, textAlign: 'center' },
  cSr: { flex: 0.6 },
  cDesc: { flex: 2, paddingHorizontal: 2 },
  cQty: { flex: 1 },
  cUnit: { flex: 0.9 },
  cEdit: { flex: 1.5, paddingHorizontal: 2, alignItems: 'stretch' },
  tInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 4,
    fontSize: 13,
    color: COLORS.darkText,
    textAlign: 'center',
    minHeight: 36,
  },

  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5 },
  input: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    fontSize: 15,
    color: COLORS.darkText,
    minHeight: 44,
  },
  inputMultiline: { minHeight: 56, textAlignVertical: 'top' },
  counter: { color: '#6c757d', fontSize: 12, marginTop: 3, alignSelf: 'flex-end' },
  counterWarn: { color: '#d97706', fontWeight: 'bold' },
  counterDanger: { color: 'red', fontWeight: 'bold' },

  button: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 16,
  },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default GatepassEntryScreen;
