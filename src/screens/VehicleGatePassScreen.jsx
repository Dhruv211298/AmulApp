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

// Read-only detail rows shown after a gate pass is picked (same fields the old
// WebView page displayed). Start KM is shown only when it has a value.
const DETAIL_ROWS = [
  { key: 'vc_vehicle_type', label: 'Vehicle Type' },
  { key: 'vc_driver_nm', label: 'Driver Name' },
  { key: 'vc_driver_mobile_no', label: 'Driver Mobile No' },
  { key: 'vc_requested_by', label: 'Requested By' },
  { key: 'vc_purpose', label: 'Purpose' },
  { key: 'dt_created_by', label: 'Gate Pass Date' },
  { key: 'nu_start_km', label: 'Start KM', onlyIfValue: true },
];

// Vehicle Gate Pass — native replacement for the upd_gp_km.php WebView.
// Movement Type (Out/In) -> list open gate passes -> pick one -> load details ->
// enter the meter (KM) reading -> submit. Out records the start KM; In records
// the end KM and closes the pass.
const VehicleGatePassScreen = () => {
  const [mvType, setMvType] = useState(''); // 'Out' | 'In'
  const [passList, setPassList] = useState([]);
  const [selectedId, setSelectedId] = useState(''); // nu_id
  const [passText, setPassText] = useState(''); // field value = search text / selected label
  const [detail, setDetail] = useState(null);
  const [meter, setMeter] = useState('');
  const [errors, setErrors] = useState({});

  const [showPassList, setShowPassList] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [plantCode, setPlantCode] = useState(''); // vc_plant_code, already stored at login
  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const selectedLabelRef = useRef(''); // label of the current selection
  const listReqId = useRef(0);
  const detailReqId = useRef(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [uid, pc, dev] = await Promise.all([
        getItem(KEYS.userId),
        getItem(KEYS.plantCode),
        getDeviceId(),
      ]);
      if (!alive) return;
      setLoginUserId((uid || '').trim());
      setPlantCode((pc || '').toString().trim());
      setDeviceId((dev || '').toString().trim());
    })();
    return () => {
      alive = false;
    };
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedId('');
    setPassText('');
    selectedLabelRef.current = '';
    setDetail(null);
    setMeter('');
    setShowPassList(false);
    setErrors({});
  }, []);

  // Typing in the Vehicle No field filters the list; editing away from the
  // current selection invalidates it.
  const onPassTextChange = t => {
    setPassText(t);
    setShowPassList(true);
    if (selectedId && t !== selectedLabelRef.current) {
      setSelectedId('');
      setDetail(null);
      setMeter('');
    }
    setErrors(prev => (prev.pass ? { ...prev, pass: undefined } : prev));
  };

  // ----- Movement type -> load the gate pass list -------------------------
  const loadList = async type => {
    const reqId = ++listReqId.current;
    setLoadingList(true);
    try {
      const resp = await apiPost(ENDPOINTS.gatePass, {
        rtype: 1,
        mv_type: type,
        plantcode: plantCode,
      });
      if (reqId !== listReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setPassList(rows);
    } catch (e) {
      if (reqId === listReqId.current) {
        setPassList([]);
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === listReqId.current) setLoadingList(false);
    }
  };

  const onPickMovement = type => {
    if (type === mvType) return;
    setMvType(type);
    setPassList([]);
    clearSelection();
    loadList(type);
  };

  // ----- Pick a gate pass -> load its details -----------------------------
  const loadDetail = async nuId => {
    const reqId = ++detailReqId.current;
    setLoadingDetail(true);
    try {
      const resp = await apiPost(ENDPOINTS.gatePass, { rtype: 2, nu_id: nuId });
      if (reqId !== detailReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setDetail(rows.length ? rows[0] : {});
    } catch (e) {
      if (reqId === detailReqId.current) {
        setDetail({});
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === detailReqId.current) setLoadingDetail(false);
    }
  };

  const onPickPass = item => {
    const label = item.vc_vehicle_no || String(item.nu_id);
    selectedLabelRef.current = label;
    setSelectedId(String(item.nu_id));
    setPassText(label);
    setShowPassList(false);
    setMeter('');
    setErrors(prev => ({ ...prev, pass: undefined }));
    loadDetail(item.nu_id);
  };

  const onMeterChange = text => {
    setMeter(String(text || '').replace(/[^0-9]/g, ''));
    setErrors(prev => (prev.meter ? { ...prev, meter: undefined } : prev));
  };

  // ----- Validate + submit ------------------------------------------------
  const validate = () => {
    const next = {};
    if (mvType !== 'Out' && mvType !== 'In') next.movement = 'Select a movement type';
    if (!selectedId) next.pass = 'Select a gate pass';
    const m = String(meter || '').trim();
    if (!m) next.meter = 'Meter reading is required';
    else if (!/^\d+$/.test(m) || parseInt(m, 10) <= 0) next.meter = 'Enter a valid KM (positive number)';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const resetForNext = () => {
    clearSelection();
    if (mvType) loadList(mvType); // refresh the list (the submitted pass drops out)
  };

  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.gatePass, {
        rtype: 3,
        nu_id: selectedId,
        mv_type: mvType,
        meter: String(meter).trim(),
        userid: loginUserId,
        imei: deviceId,
      });
      const ok = resp && String(resp.status).toLowerCase() === 'ok';
      const msg = (resp && resp.message) || (ok ? 'Data submitted successfully.' : 'Data submission failed.');
      if (ok) {
        Alert.alert('Success', msg, [{ text: 'OK', onPress: resetForNext }]);
      } else {
        Alert.alert('Could not submit', msg);
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const showStartKm = detail && detail.nu_start_km !== null && detail.nu_start_km !== undefined && detail.nu_start_km !== '';

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          showsVerticalScrollIndicator={false}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        >
          {/* Movement type + gate pass selection */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Gate Pass</Text>

            <Text style={styles.label}>
              Movement Type <Text style={styles.req}>*</Text>
            </Text>
            <View style={styles.segmentRow}>
              {['In', 'Out'].map(t => {
                const active = mvType === t;
                return (
                  <TouchableOpacity
                    key={t}
                    style={[styles.segment, active && styles.segmentActive]}
                    onPress={() => onPickMovement(t)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{t}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {errors.movement ? <Text style={styles.errorText}>{errors.movement}</Text> : null}

            {/* Gate pass picker */}
            <Text style={[styles.label, { marginTop: 14 }]}>
              Vehicle No <Text style={styles.req}>*</Text>
            </Text>
            <View style={styles.selectRow}>
              <View style={[styles.input, styles.selectField, { flex: 1 }, errors.pass && styles.inputError]}>
                <TextInput
                  style={styles.searchInline}
                  value={passText}
                  onChangeText={onPassTextChange}
                  onFocus={() => { if (mvType) setShowPassList(true); }}
                  editable={!!mvType && !loadingList}
                  placeholder={
                    !mvType ? 'Select movement type first' : loadingList ? 'Loading…' : 'Search or select vehicle'
                  }
                  placeholderTextColor="#9AA0AA"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  accessibilityLabel="Vehicle number — search or select"
                />
                {loadingList ? (
                  <ActivityIndicator size="small" color={COLORS.primaryRed} />
                ) : (
                  <TouchableOpacity
                    onPress={() => { if (mvType) setShowPassList(s => !s); }}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <Text style={styles.caret}>{showPassList ? '▲' : '▼'}</Text>
                  </TouchableOpacity>
                )}
              </View>
              {passText || selectedId ? (
                <TouchableOpacity
                  style={styles.clearBtn}
                  onPress={clearSelection}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Clear vehicle selection"
                >
                  <Text style={styles.clearBtnText}>Clear</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            {showPassList ? (
              <View style={styles.suggestBox}>
                <ScrollView
                  style={styles.suggestScroll}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  {(() => {
                    const q = passText.toUpperCase().trim();
                    // When the field still shows the current selection, list all
                    // (so the user can pick another); otherwise filter by text.
                    const isSelectionText = selectedId && passText === selectedLabelRef.current;
                    const filtered = q && !isSelectionText
                      ? passList.filter(p => String(p.vc_vehicle_no || '').toUpperCase().includes(q))
                      : passList;
                    if (!filtered.length) {
                      return <Text style={styles.suggestEmpty}>
                        {passList.length ? 'No matching gate pass' : 'No open gate passes'}
                      </Text>;
                    }
                    return filtered.map((p, i) => (
                      <TouchableOpacity
                        key={`${p.nu_id}-${i}`}
                        style={[styles.suggestRow, i > 0 && styles.suggestDivider]}
                        onPress={() => onPickPass(p)}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.suggestCode} numberOfLines={1}>{p.vc_vehicle_no}</Text>
                      </TouchableOpacity>
                    ));
                  })()}
                </ScrollView>
              </View>
            ) : null}
            {errors.pass ? <Text style={styles.errorText}>{errors.pass}</Text> : null}
          </View>

          {/* Details + meter reading */}
          {selectedId ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Details</Text>

              {loadingDetail ? (
                <View style={styles.detailLoading}>
                  <ActivityIndicator size="small" color={COLORS.primaryRed} />
                  <Text style={styles.detailLoadingText}>Loading details…</Text>
                </View>
              ) : (
                <View>
                  {DETAIL_ROWS.map(r => {
                    if (r.key === 'nu_start_km' && !showStartKm) return null;
                    const val = detail ? detail[r.key] : '';
                    return (
                      <View key={r.key} style={styles.kvRow}>
                        <Text style={styles.kvLabel}>{r.label}</Text>
                        <Text style={styles.kvValue}>{val === null || val === undefined || val === '' ? '—' : String(val)}</Text>
                      </View>
                    );
                  })}
                </View>
              )}

              <Text style={[styles.label, { marginTop: 14 }]}>
                Meter Reading (Km) <Text style={styles.req}>*</Text>
              </Text>
              <TextInput
                style={[styles.input, errors.meter && styles.inputError]}
                value={meter}
                onChangeText={onMeterChange}
                placeholder="Odometer reading"
                placeholderTextColor="#9AA0AA"
                keyboardType="number-pad"
                returnKeyType="done"
                accessibilityLabel="Meter reading in km"
              />
              {errors.meter ? <Text style={styles.errorText}>{errors.meter}</Text> : null}

              <TouchableOpacity
                style={[styles.button, isSubmitting && { opacity: 0.6 }]}
                onPress={submit}
                disabled={isSubmitting}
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
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 12, paddingBottom: 48 },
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
    marginBottom: 10,
  },
  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5 },
  req: { color: COLORS.primaryRed, fontWeight: '800' },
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
  inputError: { borderColor: COLORS.primaryRed },
  errorText: { color: COLORS.primaryRed, fontSize: 12.5, marginTop: 6, fontWeight: '600' },

  // Movement segmented control
  segmentRow: { flexDirection: 'row' },
  segment: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.primaryRed,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    backgroundColor: '#FFFFFF',
  },
  segmentActive: { backgroundColor: COLORS.primaryRed },
  segmentText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 15 },
  segmentTextActive: { color: '#FFFFFF' },

  // Select field (inline searchable) + clear
  selectRow: { flexDirection: 'row', alignItems: 'stretch' },
  selectField: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  searchInline: { flex: 1, fontSize: 15, color: COLORS.darkText, padding: 0 },
  caret: { color: COLORS.muted, fontSize: 12, marginLeft: 8 },
  clearBtn: {
    marginLeft: 8,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.primaryRed,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
  clearBtnText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 14 },

  // Dropdown list
  suggestBox: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  suggestScroll: { maxHeight: 220 },
  suggestRow: { paddingHorizontal: 12, paddingVertical: 11 },
  suggestDivider: { borderTopWidth: 1, borderTopColor: COLORS.line },
  suggestCode: { fontSize: 14, fontWeight: '700', color: COLORS.darkText },
  suggestEmpty: { paddingHorizontal: 12, paddingVertical: 12, color: COLORS.muted, fontSize: 13 },

  // Detail key-value rows
  detailLoading: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  detailLoadingText: { marginLeft: 8, color: COLORS.muted, fontSize: 13 },
  kvRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  kvLabel: { color: COLORS.mediumText, fontSize: 13, flex: 1 },
  kvValue: { color: COLORS.darkText, fontSize: 13.5, fontWeight: '600', flex: 1.3, textAlign: 'right' },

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

export default VehicleGatePassScreen;
