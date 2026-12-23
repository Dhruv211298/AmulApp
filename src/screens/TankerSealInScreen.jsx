import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Image,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import SelectField from '../components/SelectField';
import SealScanner from '../components/SealScanner';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

const CAMERA_ICON = require('../assets/camera.png');

// Tanker Seal In (gate verification on a tanker's RETURN — counterpart of Seal Out).
//   The guard picks a tanker that was sealed-out (form 190, awaiting gate-in);
//   the screen loads that tanker's PLANT originals (189 via 190->189) and renders
//   ONLY the seal fields that were actually sealed (non-empty original). The guard
//   re-types the seals they physically read (inputs start empty), and the server
//   verifies them (last-6, upper+trim). Full match records the gate seal-in (191);
//   mismatch blocks + SMS-alerts; an already-processed tanker returns a notice.
const SEAL_FIELDS = [
  { key: 'valve', label: 'Valve Seal' },
  { key: 'manhole', label: 'Manhole Seal' },
  { key: 'sampler', label: 'Sampler Seal' },
  { key: 'frontvent', label: 'Front Vent Seal' },
  { key: 'rearvent', label: 'Rear Vent Seal' },
];
const EMPTY_SEALS = { valve: '', manhole: '', sampler: '', frontvent: '', rearvent: '' };

// Remarks — same sanitization + limit as the app's other remarks fields.
const REMARKS_MAX = 150;
const REMARKS_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemarks = (text, maxLen) =>
  String(text || '')
    .replace(/[\r\n]+/g, '')
    .replace(REMARKS_BLOCKED, '')
    .slice(0, maxLen || REMARKS_MAX);

const FIRE_OPTIONS = [
  { value: 'Yes', label: 'Yes' },
  { value: 'No', label: 'No' },
];

// Match on the last 6 characters, uppercase + trimmed (matchdigit = 6).
const last6 = s => {
  const v = String(s || '').trim().toUpperCase();
  return v.length > 6 ? v.slice(-6) : v;
};

const TankerSealInScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');

  const [vehicles, setVehicles] = useState([]);     // [{seal_id, ref_no, vehicle_no, label}]
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  const [selectedSealId, setSelectedSealId] = useState('');
  const [detail, setDetail] = useState(null);       // originals + sealType + date + firefighter
  const [detailLoading, setDetailLoading] = useState(false);

  const [sealVals, setSealVals] = useState(EMPTY_SEALS);
  const [firefighter, setFirefighter] = useState('No');
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [scanField, setScanField] = useState('');

  const selectedVehicle = vehicles.find(v => v.seal_id === selectedSealId) || null;

  // Only the seal fields that were actually sealed (non-empty original) are shown.
  const visibleSeals = detail
    ? SEAL_FIELDS.filter(f => String(detail[f.key] || '').trim() !== '')
    : [];
  const isNfc = detail && String(detail.seal_type || '').toUpperCase() === 'NFC';

  const loadList = useCallback(async uid => {
    setListLoading(true);
    setListError('');
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealIn, { rtype: 'list', employee_id: uid });
      if (resp && String(resp.statusCode) === '200' && Array.isArray(resp.vehicles)) {
        setVehicles(resp.vehicles);
      } else {
        setVehicles([]);
        setListError((resp && resp.message) || 'Could not load tankers.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) setListError(MSG.NETWORK.message);
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const id = ((await getItem(KEYS.userId)) || '').trim();
      if (!mounted) return;
      setLoginUserId(id);
      loadList(id);
    })();
    return () => { mounted = false; };
  }, [loadList]);

  const clearSelection = () => {
    setSelectedSealId('');
    setDetail(null);
    setSealVals(EMPTY_SEALS);
    setFirefighter('No');
    setRemarks('');
  };

  const onSelectTanker = async sealId => {
    if (!sealId) { clearSelection(); return; }
    setSelectedSealId(sealId);
    setDetail(null);
    setSealVals(EMPTY_SEALS);
    setFirefighter('No');
    setRemarks('');
    setDetailLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealIn, { rtype: 'detail', employee_id: loginUserId, seal_id: sealId });
      if (resp && String(resp.statusCode) === '200') {
        setDetail(resp);
        setFirefighter(resp.firefighter === 'Yes' ? 'Yes' : 'No'); // preselect from the record
      } else {
        clearSelection();
        Alert.alert('Not available', (resp && resp.message) || 'No seal record found.');
      }
    } catch (e) {
      clearSelection();
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setDetailLoading(false);
    }
  };

  const setSeal = (key, val) => {
    let v = val;
    if (isNfc && v.length > 10) v = v.slice(0, 10);
    setSealVals(prev => ({ ...prev, [key]: v }));
  };

  // Client pre-check: amber warning when the entered last-6 differs from the
  // original last-6 (server is authoritative; submit is still allowed).
  const mismatchWarn = key =>
    detail && (sealVals[key] || '').trim() !== '' && last6(sealVals[key]) !== last6(detail[key]);

  const doSubmit = async () => {
    setSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealIn, {
        rtype: 'submit',
        employee_id: loginUserId,
        seal_id: selectedSealId,
        vehicle_no: selectedVehicle ? selectedVehicle.vehicle_no : '',
        valve: (sealVals.valve || '').trim(),
        manhole: (sealVals.manhole || '').trim(),
        sampler: (sealVals.sampler || '').trim(),
        frontvent: (sealVals.frontvent || '').trim(),
        rearvent: (sealVals.rearvent || '').trim(),
        firefighter,
        remarks: sanitizeRemarks(remarks.trim(), REMARKS_MAX),
      });
      const code = resp && String(resp.statusCode);
      const result = resp && resp.result;
      const dropAndReset = () => { setVehicles(prev => prev.filter(v => v.seal_id !== selectedSealId)); clearSelection(); };

      if (code === '200' && result === 'success') {
        Alert.alert('Success', resp.message || 'Tanker seal data inserted successfully.', [{ text: 'OK', onPress: dropAndReset }]);
      } else if (code === '200' && result === 'already') {
        Alert.alert('Already Done', resp.message || 'Entry already done.', [{ text: 'OK', onPress: dropAndReset }]);
      } else if (code === '200' && result === 'mismatch') {
        Alert.alert('Seal Mismatch', resp.message || 'Seals do not match. The gate has been alerted.');
      } else {
        Alert.alert('Could not submit', (resp && resp.message) || 'Please try again.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setSubmitting(false);
    }
  };

  const onSubmitPress = () => {
    if (!selectedSealId || !detail || !selectedVehicle) return Alert.alert('Select Tanker', 'Please select a tanker first.');
    for (let i = 0; i < visibleSeals.length; i++) {
      if (!(sealVals[visibleSeals[i].key] || '').trim()) {
        return Alert.alert('Seals Required', 'Please enter every seal number shown.');
      }
    }
    Alert.alert('Confirm Seal In', `Submit seal-in for ${selectedVehicle.vehicle_no}?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Submit', onPress: doSubmit },
    ]);
  };

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          showsVerticalScrollIndicator={false}
        >
          {/* Select tanker */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Select Tanker</Text>
            {listLoading ? (
              <View style={styles.row}><ActivityIndicator size="small" color={COLORS.primaryRed} /><Text style={styles.rowText}>Loading tankers…</Text></View>
            ) : (
              <>
                <Text style={styles.label}>Vehicle (Tanker) <Text style={styles.req}>*</Text></Text>
                <SelectField
                  data={vehicles.map(v => ({ value: v.seal_id, label: v.label || v.vehicle_no }))}
                  value={selectedSealId}
                  placeholder={vehicles.length ? 'Search or select tanker' : 'No tankers available'}
                  title="Select Tanker"
                  searchPlaceholder="Search vehicle number…"
                  search
                  onChange={item => onSelectTanker(item ? item.value : '')}
                />
                {listError ? (
                  <TouchableOpacity onPress={() => loadList(loginUserId)}><Text style={styles.errorRetry}>{listError}  ·  Tap to retry</Text></TouchableOpacity>
                ) : !vehicles.length ? (
                  <TouchableOpacity onPress={() => loadList(loginUserId)}><Text style={styles.hint}>No tankers awaiting gate-in.  ·  Tap to refresh</Text></TouchableOpacity>
                ) : null}
              </>
            )}
          </View>

          {/* Seal entry */}
          {selectedSealId ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Seal Verification</Text>
              {detailLoading ? (
                <View style={styles.row}><ActivityIndicator size="small" color={COLORS.primaryRed} /><Text style={styles.rowText}>Loading record…</Text></View>
              ) : detail ? (
                <>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Seal Date</Text>
                    <Text style={styles.metaValue}>{detail.date || '—'}</Text>
                  </View>
                  {isNfc ? <Text style={styles.nfcNote}>NFC seals — 10 characters max.</Text> : null}

                  {visibleSeals.map(f => (
                    <View key={f.key}>
                      <Text style={styles.label}>{f.label} <Text style={styles.req}>*</Text></Text>
                      <View style={styles.sealRow}>
                        <TextInput
                          style={[styles.input, styles.sealInput, mismatchWarn(f.key) && styles.inputWarn]}
                          value={sealVals[f.key]}
                          onChangeText={t => setSeal(f.key, t)}
                          placeholder={`Enter or scan ${f.label.toLowerCase()} no.`}
                          placeholderTextColor="#9AA0AA"
                          autoCapitalize="characters"
                          maxLength={isNfc ? 10 : undefined}
                        />
                        <TouchableOpacity style={styles.scanBtn} onPress={() => setScanField(f.key)} activeOpacity={0.85} accessibilityLabel={`Scan ${f.label}`}>
                          <Image source={CAMERA_ICON} style={styles.scanIcon} />
                          <Text style={styles.scanBtnText}>Scan</Text>
                        </TouchableOpacity>
                      </View>
                      {mismatchWarn(f.key) ? (
                        <Text style={styles.warnText}>Doesn't match the plant seal — double-check before submitting.</Text>
                      ) : null}
                    </View>
                  ))}

                  <Text style={styles.label}>Fire Fighter Present?</Text>
                  <View style={styles.radioRow}>
                    {FIRE_OPTIONS.map(opt => {
                      const sel = firefighter === opt.value;
                      return (
                        <TouchableOpacity
                          key={opt.value}
                          style={[styles.radioOption, sel && styles.radioOptionSel]}
                          onPress={() => setFirefighter(opt.value)}
                          activeOpacity={0.85}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: sel }}
                        >
                          <View style={[styles.radioCircle, sel && styles.radioCircleSel]}>{sel ? <View style={styles.radioDot} /> : null}</View>
                          <Text style={[styles.radioLabel, sel && styles.radioLabelSel]}>{opt.label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  <Text style={styles.label}>Remarks</Text>
                  <TextInput
                    style={[styles.input, styles.inputMultiline]}
                    value={remarks}
                    onChangeText={t => setRemarks(sanitizeRemarks(t, REMARKS_MAX))}
                    placeholder="Optional"
                    placeholderTextColor="#9AA0AA"
                    multiline
                    maxLength={REMARKS_MAX}
                    textAlignVertical="top"
                  />
                  <Text
                    style={[
                      styles.counter,
                      remarks.length >= REMARKS_MAX && styles.counterDanger,
                      remarks.length >= REMARKS_MAX * 0.9 && remarks.length < REMARKS_MAX && styles.counterWarn,
                    ]}
                  >
                    {remarks.length} / {REMARKS_MAX}
                  </Text>

                  <TouchableOpacity
                    style={[styles.button, submitting && { opacity: 0.6 }]}
                    onPress={onSubmitPress}
                    disabled={submitting}
                    activeOpacity={0.85}
                  >
                    {submitting ? (
                      <View style={styles.row}><ActivityIndicator color="#FFF" /><Text style={styles.btnBusyText}>Submitting…</Text></View>
                    ) : (
                      <Text style={styles.buttonText}>Submit Seal In</Text>
                    )}
                  </TouchableOpacity>
                </>
              ) : null}
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.emptyState}>Select a tanker above to enter its seals.</Text>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <SealScanner
        visible={!!scanField}
        title={scanField ? (SEAL_FIELDS.find(f => f.key === scanField) || {}).label : ''}
        maxLen={isNfc ? 10 : undefined}
        onResult={text => { if (scanField) setSeal(scanField, text); }}
        onClose={() => setScanField('')}
      />
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 12, paddingBottom: 160 },

  card: { backgroundColor: 'transparent', borderRadius: 14, padding: 13, borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.40)', marginBottom: 10 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: COLORS.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10 },

  row: { flexDirection: 'row', alignItems: 'center' },
  rowText: { marginLeft: 8, color: COLORS.muted, fontSize: 14 },

  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5, marginTop: 12 },
  req: { color: COLORS.primaryRed, fontWeight: '800' },
  hint: { marginTop: 10, color: COLORS.muted, fontSize: 12.5 },
  errorRetry: { marginTop: 10, color: COLORS.primaryRed, fontSize: 12.5, fontWeight: '600' },
  nfcNote: { marginTop: 10, color: '#B45309', fontSize: 12, fontWeight: '700' },

  input: { backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: COLORS.inputBorder, fontSize: 15, color: COLORS.darkText, minHeight: 46 },
  inputWarn: { borderColor: '#d97706', borderWidth: 1.5 },
  inputMultiline: { minHeight: 72, paddingTop: 10 },
  warnText: { color: '#B45309', fontSize: 12, fontWeight: '600', marginTop: 5 },
  counter: { alignSelf: 'flex-end', marginTop: 6, fontSize: 12, color: COLORS.muted, fontWeight: '600' },
  counterWarn: { color: '#d97706' },
  counterDanger: { color: COLORS.primaryRed },

  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  metaLabel: { color: COLORS.darkText, fontWeight: '700', fontSize: 13 },
  metaValue: { color: COLORS.mediumText, fontWeight: '700', fontSize: 13.5 },

  sealRow: { flexDirection: 'row', alignItems: 'center' },
  sealInput: { flex: 1 },
  scanBtn: { marginLeft: 8, flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.redTint || '#FFF0F0', borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 12, paddingHorizontal: 12, minHeight: 46 },
  scanIcon: { width: 20, height: 20, resizeMode: 'contain', tintColor: COLORS.primaryRed, marginRight: 6 },
  scanBtnText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 13 },

  radioRow: { flexDirection: 'row', gap: 10, marginTop: 2 },
  radioOption: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1.5, borderColor: COLORS.inputBorder, borderRadius: 12, backgroundColor: '#fff' },
  radioOptionSel: { borderColor: COLORS.primaryRed, backgroundColor: COLORS.redTint || '#FFF0F0' },
  radioCircle: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#B9BEC7', alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  radioCircleSel: { borderColor: COLORS.primaryRed },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.primaryRed },
  radioLabel: { color: COLORS.darkText, fontSize: 14, fontWeight: '600' },
  radioLabelSel: { color: COLORS.primaryRed, fontWeight: '700' },

  emptyState: { color: COLORS.muted, fontSize: 13.5, fontStyle: 'italic', textAlign: 'center', paddingVertical: 14 },

  button: { backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingVertical: 14, alignItems: 'center', marginTop: 22 },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default TankerSealInScreen;
