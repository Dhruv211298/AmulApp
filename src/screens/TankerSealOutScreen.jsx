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
import DeviceInfo from 'react-native-device-info';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import SelectField from '../components/SelectField';
import SealScanner from '../components/SealScanner';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

const CAMERA_ICON = require('../assets/camera.png');

// Tanker Seal Out (gate verification before a filled tanker leaves).
//   The guard picks a tanker (form 189, awaiting gate-out), enters the physical
//   seal numbers they read on the tanker (OCR-assisted), and submits. The
//   server compares against the QA originals: full match -> records gate seal-out
//   (form 190) + frees the tanker; any mismatch -> blocks and SMS-alerts the gate.
//   Originals are never shown here — the guard verifies by reading the tanker.
const SEAL_FIELDS = [
  { key: 'valve', label: 'Valve Seal', required: true },
  { key: 'manhole', label: 'Manhole Seal', required: true },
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

const TankerSealOutScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');


  // Vehicle list
  const [vehicles, setVehicles] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  // Selection + seal record
  const [selectedSealId, setSelectedSealId] = useState('');
  const [detail, setDetail] = useState(null);       // record metadata (which fields, nfc, firefighter, date)
  const [detailLoading, setDetailLoading] = useState(false);

  const [sealVals, setSealVals] = useState(EMPTY_SEALS);
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [scanField, setScanField] = useState(''); // which seal field is being scanned

  const loadList = useCallback(async uid => {
    setListLoading(true);
    setListError('');
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealOut, { rtype: 'list', employee_id: uid });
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
    return () => {
      mounted = false;
    };
  }, [loadList]);

  const clearSelection = () => {
    setSelectedSealId('');
    setDetail(null);
    setSealVals(EMPTY_SEALS);
    setRemarks('');
  };

  const onSelectVehicle = async sealId => {
    if (!sealId) { clearSelection(); return; }
    setSelectedSealId(sealId);
    setDetail(null);
    setSealVals(EMPTY_SEALS);
    setRemarks('');
    setDetailLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealOut, { rtype: 'detail', employee_id: loginUserId, seal_id: sealId });
      if (resp && String(resp.statusCode) === '200') {
        setDetail(resp);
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

  // Which seal fields to show: only those whose ORIGINAL (from the record) is non-empty.
  const visibleSeals = detail
    ? SEAL_FIELDS.filter(f => String(detail[f.key] || '').trim() !== '')
    : [];
  const isNfc = detail && String(detail.seal_type || '').toUpperCase() === 'NFC';

  const setSeal = (key, val) => {
    let v = val;
    if (isNfc && v.length > 10) v = v.slice(0, 10);
    setSealVals(prev => ({ ...prev, [key]: v }));
  };

  const doSubmit = async () => {
    setSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.tankerSealOut, {
        rtype: 'submit',
        employee_id: loginUserId,
        seal_id: selectedSealId,
        vehicle_no: detail.vehicle_no || '',
        valve: (sealVals.valve || '').trim(),
        manhole: (sealVals.manhole || '').trim(),
        sampler: (sealVals.sampler || '').trim(),
        frontvent: (sealVals.frontvent || '').trim(),
        rearvent: (sealVals.rearvent || '').trim(),
        firefighter: detail.firefighter === 'Yes' ? 'Yes' : 'No',
        remarks: sanitizeRemarks(remarks.trim(), REMARKS_MAX),
        app_version: DeviceInfo.getVersion(),
      });
      const code = resp && String(resp.statusCode);
      if (code === '200') {
        Alert.alert('Success', resp.message || 'Tanker seal data inserted successfully.', [
          { text: 'OK', onPress: () => { setVehicles(prev => prev.filter(v => v.seal_id !== selectedSealId)); clearSelection(); } },
        ]);
      } else if (code === '409') {
        // Seal mismatch — server did NOT save. Show prominently, never as success.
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
    if (!selectedSealId || !detail) return Alert.alert('Select Tanker', 'Please select a tanker first.');
    if (!(sealVals.valve || '').trim() || !(sealVals.manhole || '').trim()) {
      return Alert.alert('Seals Required', 'Valve and Manhole seal numbers are required.');
    }
    Alert.alert('Confirm Seal Out', `Submit seal-out for ${detail.vehicle_no}?`, [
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
                  onChange={item => onSelectVehicle(item ? item.value : '')}
                />
                {listError ? (
                  <TouchableOpacity onPress={() => loadList(loginUserId)}><Text style={styles.errorRetry}>{listError}  ·  Tap to retry</Text></TouchableOpacity>
                ) : !vehicles.length ? (
                  <TouchableOpacity onPress={() => loadList(loginUserId)}><Text style={styles.hint}>No tankers awaiting seal-out at your plant.  ·  Tap to refresh</Text></TouchableOpacity>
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
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Fire Fighter Present?</Text>
                    <Text style={[styles.metaValue, { color: detail.firefighter === 'Yes' ? '#1F7A3D' : COLORS.mediumText }]}>{detail.firefighter || '—'}</Text>
                  </View>
                  {isNfc ? <Text style={styles.nfcNote}>NFC seals — 10 characters max.</Text> : null}

                  {visibleSeals.map(f => (
                    <View key={f.key}>
                      <Text style={styles.label}>{f.label} {f.required ? <Text style={styles.req}>*</Text> : null}</Text>
                      <View style={styles.sealRow}>
                        <TextInput
                          style={[styles.input, styles.sealInput]}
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
                    </View>
                  ))}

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
                      <Text style={styles.buttonText}>Submit Seal Out</Text>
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
  inputMultiline: { minHeight: 72, paddingTop: 10 },
  sealRow: { flexDirection: 'row', alignItems: 'center' },
  sealInput: { flex: 1 },
  scanBtn: { marginLeft: 8, flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.redTint || '#FFF0F0', borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 12, paddingHorizontal: 12, minHeight: 46 },
  scanIcon: { width: 20, height: 20, resizeMode: 'contain', tintColor: COLORS.primaryRed, marginRight: 6 },
  scanBtnText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 13 },
  counter: { alignSelf: 'flex-end', marginTop: 6, fontSize: 12, color: COLORS.muted, fontWeight: '600' },
  counterWarn: { color: '#d97706' },
  counterDanger: { color: COLORS.primaryRed },

  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  metaLabel: { color: COLORS.darkText, fontWeight: '700', fontSize: 13 },
  metaValue: { color: COLORS.mediumText, fontWeight: '700', fontSize: 13.5 },

  emptyState: { color: COLORS.muted, fontSize: 13.5, fontStyle: 'italic', textAlign: 'center', paddingVertical: 14 },

  button: { backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingVertical: 14, alignItems: 'center', marginTop: 22 },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default TankerSealOutScreen;
