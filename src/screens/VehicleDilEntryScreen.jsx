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

// Remarks sanitisation — identical to the Vehicle In page: strip Enter/newlines
// and the same blocked character set the web pages reject, then hard-cap length.
const REMARKS_MAX = 50;
const REMARKS_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemarks = (text, maxLen) =>
  String(text || '')
    .replace(/[\r\n]+/g, '')
    .replace(REMARKS_BLOCKED, '')
    .slice(0, maxLen || REMARKS_MAX);

// Read-only fields filled from the DIL lookup.
const DETAIL_ROWS = [
  { key: 'vc_vehicle_no', label: 'Vehicle No' },
  { key: 'vc_transport_name', label: 'Transport Name' },
  { key: 'vc_from', label: 'From' },
  { key: 'vc_to', label: 'To' },
];

// Vehicle DIL Entry — scan-first. The guard scans the DIL QR sticker (payload is
// base64(dil_no); we pass it through AS-IS). The server looks up the vehicle,
// we show it read-only, and Submit stamps the gate scan, moves the DIL to
// "awaiting agent confirmation", and triggers the agent's SMS/WhatsApp link.
const VehicleDilEntryScreen = () => {
  const [dilId, setDilId] = useState('');      // the scanned base64(dil_no), as-is
  const [detail, setDetail] = useState(null);  // lookup result (null = none)
  const [remarks, setRemarks] = useState('');  // optional gate remarks
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);     // lookup in flight
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [note, setNote] = useState('');

  const [sectionId, setSectionId] = useState('');
  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const lookupReqId = useRef(0);

  // Resolve session context once on mount. The section id is already held after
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
      setSectionId(s === '0' ? '' : s); // ignore "0"
      setDeviceId((dev || '').toString().trim());
    })();
    return () => { alive = false; };
  }, []);

  const clearForm = useCallback(() => {
    setDilId('');
    setDetail(null);
    setRemarks('');
    setNote('');
  }, []);

  // ----- DIL lookup -------------------------------------------------------
  const lookupDil = async scanned => {
    const reqId = ++lookupReqId.current;
    setIsLoading(true);
    try {
      // Pass the scanned string through AS-IS (it is base64(dil_no)).
      const resp = await apiPost(ENDPOINTS.dilEntry, { rtype: 1, dil_id: scanned });
      if (reqId !== lookupReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      if (rows.length) {
        setDetail(rows[0]);
        setNote('');
      } else {
        setDetail(null);
        setNote('Invalid DIL — not found.');
      }
    } catch (e) {
      if (reqId === lookupReqId.current) {
        setDetail(null);
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === lookupReqId.current) setIsLoading(false);
    }
  };

  const onQrScanned = async scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    if (!raw) {
      Alert.alert(MSG.QR_UNREADABLE.title, MSG.QR_UNREADABLE.message);
      return;
    }
    setDilId(raw);
    setDetail(null);
    setNote('');
    await lookupDil(raw);
  };

  // ----- Submit -----------------------------------------------------------
  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!dilId || !detail) return; // Submit is disabled without a valid lookup

    setIsSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.dilEntry, {
        rtype: 2,
        dil_no: dilId,   // base64 string from scan, as-is
        im0ei: deviceId, // param name kept to match the endpoint
        userid: loginUserId,
        sectionid: sectionId,
        remarks: sanitizeRemarks(remarks.trim(), REMARKS_MAX),
      });
      const ok = resp && String(resp.statusCode) === '200';
      const msg = (resp && resp.message) || (ok ? 'Message sent successfully' : 'Something went wrong. Please try again.');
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

  const canSubmit = !!dilId && !!detail && !isLoading;

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          {/* Scan */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Vehicle DIL Entry</Text>
            <Text style={styles.cardSub}>Scan the DIL sticker to load the vehicle, then submit.</Text>
            <TouchableOpacity
              style={[styles.scanBtn, (isLoading || isSubmitting) && { opacity: 0.6 }]}
              onPress={() => setIsScannerOpen(true)}
              disabled={isLoading || isSubmitting}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Scan DIL sticker"
            >
              {isLoading ? (
                <View style={styles.scanBusyRow}>
                  <ActivityIndicator color="#FFFFFF" size="small" />
                  <Text style={styles.scanBtnText}>Checking…</Text>
                </View>
              ) : (
                <>
                  <Image source={QR_ICON} style={styles.qrImg} />
                  <Text style={styles.scanBtnText}>Scan DIL</Text>
                </>
              )}
            </TouchableOpacity>
            {note ? <Text style={styles.note}>{note}</Text> : null}
          </View>

          {/* Details (read-only) + Submit */}
          {detail ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>DIL Details</Text>
              {DETAIL_ROWS.map(r => {
                const val = detail[r.key];
                return (
                  <View key={r.key} style={styles.kvRow}>
                    <Text style={styles.kvLabel}>{r.label}</Text>
                    <Text style={styles.kvValue}>
                      {val === null || val === undefined || val === '' ? '—' : String(val)}
                    </Text>
                  </View>
                );
              })}

              <Text style={[styles.label, { marginTop: 14 }]}>Remarks</Text>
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
            hint="Align the DIL sticker within the frame"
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
  content: { padding: 12, paddingBottom: 28 },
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

export default VehicleDilEntryScreen;
