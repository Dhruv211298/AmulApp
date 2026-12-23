import React, { useEffect, useState, useCallback } from 'react';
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
  Modal,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import { COLORS } from '../theme';
import { ENDPOINTS, BASE_URL } from '../config';
import { MSG } from '../constants/messages';
import BrandLoader from '../components/BrandLoader';

// Returnable Material Outward — native (no camera; challan images are VIEW-only).
//   Step 1  Look up a returnable-inward record by its Inward No (section + state
//           are verified server-side; the app shows the right message).
//   Step 2  Review the loaded record, its challan images, and the material
//           outwarded so far; then record a new outward event
//           (Status + Material Outwarded + Gatepass No).
//
// Lifecycle: nu_status 0 Material In -> 1 Partially Out -> 2 Fully Out. Only
// records in the guard's own section and with status 0/1 can be outwarded.
const STATUS_OPTIONS = [
  { value: '1', label: 'Partially Out' },
  { value: '2', label: 'Fully Out' },
];

// Read-only fields loaded from the inward record (display order).
const INFO_FIELDS = [
  { key: 'inward_date',   label: 'Inward Date' },
  { key: 'vehicle_no',    label: 'Vehicle Number' },
  { key: 'invoice_no',    label: 'Invoice / Challan No' },
  { key: 'supplier',      label: 'Supplier Name' },
  { key: 'driver_mobile', label: "Driver's Mobile No" },
];

const VendorMatOutwardScreen = () => {
  const [inwardNo, setInwardNo] = useState('');
  const [loaded, setLoaded] = useState(false);         // step 2 visible?

  const [record, setRecord] = useState(null);          // read-only loaded fields
  const [challans, setChallans] = useState([]);        // [{ id, desc, file }]
  const [outlist, setOutlist] = useState([]);          // [{ date, material, gatepass_no, action_by }]

  // Editable outward fields (all required)
  const [status, setStatus] = useState('');            // '1' | '2'
  const [remark, setRemark] = useState('');            // Material Outwarded
  const [gatepassNo, setGatepassNo] = useState('');

  const [loginUserId, setLoginUserId] = useState('');
  const [loading, setLoading] = useState(false);       // lookup
  const [submitting, setSubmitting] = useState(false);

  // Challan image viewer
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerUri, setViewerUri] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      const uid = await getItem(KEYS.userId);
      if (alive) setLoginUserId((uid || '').toString().trim());
    })();
    return () => { alive = false; };
  }, []);

  // Typing a new Inward No invalidates the loaded step-2 data.
  const onInwardNoChange = raw => {
    setInwardNo(raw.replace(/[^0-9]/g, ''));
    if (loaded) {
      setLoaded(false);
      setRecord(null);
      setChallans([]);
      setOutlist([]);
      setStatus('');
      setRemark('');
      setGatepassNo('');
    }
  };

  // ----- Step 1: lookup ----------------------------------------------------
  const getDetails = async () => {
    if (!loginUserId) return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    const no = inwardNo.trim();
    if (!no) return Alert.alert('Inward No', 'Please enter the Inward Number.');

    setLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.vendorMatOutward, { rtype: 'lookup', inward_no: no, userid: loginUserId });
      if (resp && String(resp.status) === 'success' && resp.record) {
        setRecord(resp.record);
        setChallans(Array.isArray(resp.challans) ? resp.challans : []);
        setOutlist(Array.isArray(resp.outlist) ? resp.outlist : []);
        // Default the dropdown to the record's current status when it is
        // already Partially Out; otherwise make the guard choose.
        setStatus(String(resp.record.status) === '1' ? '1' : '');
        setRemark('');
        setGatepassNo('');
        setLoaded(true);
      } else {
        setLoaded(false);
        Alert.alert('Lookup', (resp && resp.message) || 'Invalid Inward Number');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setLoading(false);
    }
  };

  // Open a stored challan image (served by the token-guarded API rtype=view).
  const openStoredPhoto = async file => {
    if (!file) return;
    const [token, device] = await Promise.all([getItem(KEYS.apiToken), getDeviceId()]);
    const uri =
      `${BASE_URL}/${ENDPOINTS.vendorMatOutward}?rtype=view` +
      `&file=${encodeURIComponent(file)}` +
      `&token=${encodeURIComponent(token || '')}` +
      `&device_id=${encodeURIComponent(device || '')}` +
      `&employee_id=${encodeURIComponent(loginUserId || '')}`;
    setViewerUri(uri);
    setViewerOpen(true);
  };

  const resetAll = useCallback(() => {
    setInwardNo('');
    setLoaded(false);
    setRecord(null);
    setChallans([]);
    setOutlist([]);
    setStatus('');
    setRemark('');
    setGatepassNo('');
  }, []);

  // ----- Step 2: submit outward -------------------------------------------
  const submit = async () => {
    if (!loginUserId) return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    if (status !== '1' && status !== '2') return Alert.alert('Status', 'Please select a status.');
    // Material Outwarded is required only for Partially Out (1); optional for Fully Out (2).
    if (status === '1' && !remark.trim()) return Alert.alert('Material Outwarded', 'Please enter the material outwarded.');
    if (!gatepassNo.trim()) return Alert.alert('Gatepass No', 'Please enter the gatepass number.');

    setSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.vendorMatOutward, {
        rtype: 'submit',
        inward_no: inwardNo.trim(),
        status,
        remark: remark.trim(),
        gatepass_no: gatepassNo.trim(),
        userid: loginUserId,
      });
      if (resp && String(resp.status) === 'success') {
        Alert.alert('Success', resp.message || 'Details updated successfully', [{ text: 'OK', onPress: resetAll }]);
      } else {
        Alert.alert('Could not submit', (resp && resp.message) || 'Please try again.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setSubmitting(false);
    }
  };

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
          {/* Step 1 — lookup */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Lookup</Text>
            <Text style={styles.label}>Inward No <Text style={styles.req}>*</Text></Text>
            <TextInput
              style={styles.input}
              value={inwardNo}
              onChangeText={onInwardNoChange}
              keyboardType="number-pad"
              placeholder="Enter Inward Number"
              placeholderTextColor="#9AA0AA"
              returnKeyType="search"
              onSubmitEditing={getDetails}
            />
            <TouchableOpacity
              style={[styles.getBtn, (loading || !inwardNo) && { opacity: 0.6 }]}
              onPress={getDetails}
              disabled={loading || !inwardNo}
              activeOpacity={0.85}
            >
              {loading ? (
                <View style={styles.btnBusyRow}><ActivityIndicator color="#FFFFFF" /><Text style={styles.btnBusyText}>Loading…</Text></View>
              ) : (
                <Text style={styles.getBtnText}>Get Details</Text>
              )}
            </TouchableOpacity>
          </View>

          {loaded && record ? (
            <>
              {/* Loaded read-only fields */}
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Inward Details</Text>
                {INFO_FIELDS.map((f, i) => (
                  <View key={f.key} style={[styles.infoRow, i === INFO_FIELDS.length - 1 && styles.infoRowLast]}>
                    <Text style={styles.infoLabel}>{f.label}</Text>
                    <Text style={styles.infoValue}>{String(record[f.key] == null || record[f.key] === '' ? '—' : record[f.key])}</Text>
                  </View>
                ))}
              </View>

              {/* Challan images (view-only) */}
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Challan Images ({challans.length})</Text>
                {challans.length ? (
                  challans.map(c => (
                    <View key={String(c.id)} style={styles.lineRow}>
                      <Text style={styles.lineSr}>#{c.id}</Text>
                      <Text style={styles.lineDesc} numberOfLines={2}>{c.desc || '—'}</Text>
                      {c.file ? (
                        <TouchableOpacity onPress={() => openStoredPhoto(c.file)} style={styles.viewBtn} activeOpacity={0.8}>
                          <Text style={styles.viewBtnText}>View</Text>
                        </TouchableOpacity>
                      ) : (
                        <Text style={styles.noFile}>No image</Text>
                      )}
                    </View>
                  ))
                ) : (
                  <Text style={styles.note}>No challan images on this inward.</Text>
                )}
              </View>

              {/* Material outwarded till now */}
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Material Outwarded Till Now</Text>
                {outlist.length ? (
                  outlist.map((o, i) => (
                    <View key={i} style={styles.outRow}>
                      <Text style={styles.outMat} numberOfLines={3}>{o.material || '—'}</Text>
                      <View style={styles.outMetaRow}>
                        <Text style={styles.outMeta}>Gatepass: <Text style={styles.outMetaVal}>{o.gatepass_no || '—'}</Text></Text>
                        <Text style={styles.outMeta}>{o.date || ''}</Text>
                      </View>
                      <Text style={styles.outBy}>By: {o.action_by || '—'}</Text>
                    </View>
                  ))
                ) : (
                  <Text style={styles.note}>No material outwarded yet.</Text>
                )}
              </View>

              {/* Editable outward details */}
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Outward Details</Text>

                <Text style={styles.label}>Status <Text style={styles.req}>*</Text></Text>
                <View style={styles.radioRow}>
                  {STATUS_OPTIONS.map(opt => {
                    const sel = status === opt.value;
                    return (
                      <TouchableOpacity
                        key={opt.value}
                        style={[styles.radioOption, sel && styles.radioOptionSel]}
                        onPress={() => setStatus(opt.value)}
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

                <Text style={styles.label}>
                  Material Outwarded{' '}
                  {status === '1' ? (
                    <Text style={styles.req}>*</Text>
                  ) : status === '2' ? (
                    <Text style={styles.optional}>(optional)</Text>
                  ) : null}
                </Text>
                <TextInput
                  style={[styles.input, styles.inputMultiline]}
                  value={remark}
                  onChangeText={setRemark}
                  placeholder="Describe the material leaving"
                  placeholderTextColor="#9AA0AA"
                  multiline
                  textAlignVertical="top"
                />

                <Text style={styles.label}>Gatepass No <Text style={styles.req}>*</Text></Text>
                <TextInput
                  style={styles.input}
                  value={gatepassNo}
                  onChangeText={setGatepassNo}
                  placeholder="Enter gatepass number"
                  placeholderTextColor="#9AA0AA"
                  autoCapitalize="characters"
                />
              </View>

              {/* Submit */}
              <TouchableOpacity
                style={[styles.button, submitting && { opacity: 0.6 }]}
                onPress={submit}
                disabled={submitting}
                activeOpacity={0.85}
              >
                {submitting ? (
                  <View style={styles.btnBusyRow}><ActivityIndicator color="#FFFFFF" /><Text style={styles.btnBusyText}>Submitting…</Text></View>
                ) : (
                  <Text style={styles.buttonText}>Submit</Text>
                )}
              </TouchableOpacity>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      {(loading || submitting) ? (
        <BrandLoader title="Returnable Material Outward" caption={submitting ? 'Submitting…' : 'Loading…'} />
      ) : null}

      {/* Challan image viewer */}
      <Modal visible={viewerOpen} transparent animationType="fade" onRequestClose={() => setViewerOpen(false)}>
        <View style={styles.viewerBackdrop}>
          {viewerUri ? <Image source={{ uri: viewerUri }} style={styles.viewerImg} resizeMode="contain" /> : null}
          <TouchableOpacity style={styles.viewerClose} onPress={() => setViewerOpen(false)} activeOpacity={0.85}>
            <Text style={styles.viewerCloseText}>Close</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 12, paddingBottom: 160 },
  card: { backgroundColor: 'transparent', borderRadius: 14, padding: 13, borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.40)', marginBottom: 10 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: COLORS.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  note: { color: COLORS.mediumText, fontSize: 12.5, fontStyle: 'italic', marginTop: 4 },

  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5, marginTop: 10 },
  req: { color: COLORS.primaryRed, fontWeight: '700' },
  optional: { color: COLORS.muted, fontWeight: '600', fontSize: 12 },
  input: { backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: COLORS.inputBorder, fontSize: 15, color: COLORS.darkText, minHeight: 46 },
  inputReadonly: { backgroundColor: '#F7F7F8', color: COLORS.mediumText, fontWeight: '700' },
  inputMultiline: { minHeight: 92, paddingTop: 10 },

  // Compact read-only label/value rows (Inward Details) — bold title + value on one line.
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  infoRowLast: { borderBottomWidth: 0 },
  infoLabel: { color: COLORS.darkText, fontWeight: '700', fontSize: 13, marginRight: 12 },
  infoValue: { color: COLORS.mediumText, fontSize: 13.5, fontWeight: '600', flex: 1, textAlign: 'right' },

  // Status radio group
  radioRow: { flexDirection: 'row', marginTop: 2, gap: 10 },
  radioOption: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 11, paddingHorizontal: 12, borderWidth: 1.5, borderColor: COLORS.inputBorder, borderRadius: 12, backgroundColor: '#fff' },
  radioOptionSel: { borderColor: COLORS.primaryRed, backgroundColor: COLORS.redTint },
  radioCircle: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#B9BEC7', alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  radioCircleSel: { borderColor: COLORS.primaryRed },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.primaryRed },
  radioLabel: { color: COLORS.darkText, fontSize: 14, fontWeight: '600' },
  radioLabelSel: { color: COLORS.primaryRed, fontWeight: '700' },

  getBtn: { backgroundColor: COLORS.primaryRed, borderRadius: 12, alignItems: 'center', paddingVertical: 12, marginTop: 14 },
  getBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },

  // Challan images list
  lineRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  lineSr: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 13, width: 42 },
  lineDesc: { color: COLORS.darkText, fontSize: 13.5, flex: 1, paddingRight: 8 },
  viewBtn: { borderWidth: 1, borderColor: 'rgba(31,122,61,0.45)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fff' },
  viewBtnText: { color: '#1F7A3D', fontWeight: '700', fontSize: 12.5 },
  noFile: { color: COLORS.mediumText, fontSize: 12, fontStyle: 'italic' },

  // Outwarded-till-now list
  outRow: { paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  outMat: { color: COLORS.darkText, fontSize: 13.5, fontWeight: '600' },
  outMetaRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 3 },
  outMeta: { color: COLORS.mediumText, fontSize: 12 },
  outMetaVal: { color: COLORS.darkText, fontWeight: '700' },
  outBy: { color: COLORS.mediumText, fontSize: 12, marginTop: 2 },

  button: { backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingVertical: 13, alignItems: 'center', marginTop: 6 },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },

  viewerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
  viewerImg: { width: '92%', height: '80%' },
  viewerClose: { position: 'absolute', bottom: 40, backgroundColor: COLORS.primaryRed, borderRadius: 12, paddingHorizontal: 28, paddingVertical: 11 },
  viewerCloseText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});

export default VendorMatOutwardScreen;
