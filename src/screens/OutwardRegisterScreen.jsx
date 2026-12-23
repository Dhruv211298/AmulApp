// ===========================================================================
// OutwardRegisterScreen.jsx
// ---------------------------------------------------------------------------
// Dispatch-gate verification (finished-goods OUTWARD register), native rebuild
// of the legacy WebView flow. The guard:
//   1. picks a gated-in, not-yet-out vehicle (server-derived for their plant),
//   2. SCANs each invoice QR (## delimited), with a vehicle-match guard,
//   3. re-counts the load and saves each verified invoice to a running list,
//   4. RELEASES the vehicle (OUT) — which runs weight reconciliation, surfaces
//      any weight variation at the gate, closes the dispatch master and fires
//      the distribution push server-side.
//
// Conventions: apiPost (token auto-attached), employee id identity, standard
// red theme, SelectField dropdown, QrScanner. No GPS/location anywhere.
//   Backend: outward_vehicle_list.php / outward_invoice_save.php /
//            outward_vehicle_out.php (+ plexitech_api.php, server-side).
// ===========================================================================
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
  Alert,
  Modal,
  ActivityIndicator,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';
import QrScanner from '../components/QrScanner';
import ScannerBoundary from '../components/ScannerBoundary';
import BrandLoader from '../components/BrandLoader';
import SelectField from '../components/SelectField';

const SCAN_CODE_TYPES = ['qr', 'code-128', 'code-39', 'code-93'];
const REMARKS_MAX = 150;

// last 3 chars, upper-cased and space-stripped — the vehicle-match key.
const last3 = s => String(s || '').toUpperCase().replace(/\s+/g, '').slice(-3);

const OutwardRegisterScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');
  const [plant, setPlant] = useState('');

  const [loadingVehicles, setLoadingVehicles] = useState(true);
  const [vehicles, setVehicles] = useState([]);          // [{value, label, vehicleno}]
  const [inwardId, setInwardId] = useState(null);         // selected nu_data_no
  const [vehicleNo, setVehicleNo] = useState('');         // selected vehicle no

  const [scannerOpen, setScannerOpen] = useState(false);

  const [verify, setVerify] = useState(null);             // parsed invoice awaiting verify
  const [vCases, setVCases] = useState('');
  const [vPacks, setVPacks] = useState('');
  const [vRemarks, setVRemarks] = useState('');

  const [invoices, setInvoices] = useState([]);           // verified, this vehicle
  const [saving, setSaving] = useState(false);
  const [releasing, setReleasing] = useState(false);

  // ---- initial load --------------------------------------------------------
  const loadVehicles = useCallback(async uid => {
    setLoadingVehicles(true);
    try {
      const resp = await apiPost(ENDPOINTS.outwardVehicleList, { employee_id: uid });
      const list = Array.isArray(resp && resp.vehicles) ? resp.vehicles : [];
      setVehicles(
        list.map(v => ({ value: String(v.inward_id), label: v.label, vehicleno: v.vehicleno })),
      );
      if (resp && resp.plant) setPlant(String(resp.plant));
    } catch (e) {
      if (e && e.sessionExpired) return;
      Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setLoadingVehicles(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const uid = (await getItem(KEYS.userId)) || '';
      setLoginUserId(uid);
      if (uid) loadVehicles(uid);
      else setLoadingVehicles(false);
    })();
  }, [loadVehicles]);

  // ---- vehicle selection ---------------------------------------------------
  const onVehicleChange = item => {
    const val = item && item.value != null ? String(item.value) : null;
    setInwardId(val);
    setVehicleNo(val ? String(item.vehicleno || '') : '');
    setInvoices([]); // a new vehicle starts a fresh verified list
  };

  // ---- scan + parse --------------------------------------------------------
  const onQrScanned = scannedValue => {
    setScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    const t = raw.split('##').map(s => s.trim());
    if (t.length < 8) {
      Alert.alert(MSG.QR_UNREADABLE.title, MSG.QR_UNREADABLE.message);
      return;
    }
    const invVehicle = t[4] || '';
    if (invVehicle.replace(/\s+/g, '').length <= 3) {
      Alert.alert('Vehicle Mismatch', 'Vehicle No Is Not Mentioned or Incorrect In Invoice');
      return;
    }
    if (last3(invVehicle) !== last3(vehicleNo)) {
      Alert.alert('Vehicle Mismatch', 'Vehicle No Is Not Matching');
      return;
    }
    setVCases('');
    setVPacks('');
    setVRemarks('');
    setVerify({
      invoiceNo: t[1] || '',
      invoiceDate: t[2] || '',
      customer: t[3] || '',
      invVehicle,
      lineItems: t[5] || '',
      cases: t[6] || '',
      packs: t[7] || '',
      po: t.length > 8 ? t[8] || '' : '',
      grossWt: t.length > 8 ? t[9] || '' : '',
      qrcode: raw,
    });
  };

  // ---- save one invoice ----------------------------------------------------
  const saveInvoice = async () => {
    if (!verify) return;
    if (!String(vCases).trim() || !String(vPacks).trim() || !vRemarks.trim()) {
      Alert.alert('Missing Details', 'Verified Cases, Verified Packs and Remarks are all required.');
      return;
    }
    setSaving(true);
    try {
      const resp = await apiPost(ENDPOINTS.outwardInvoiceSave, {
        employee_id: loginUserId,
        inwardrefno: inwardId,
        invoiceno: verify.invoiceNo,
        invoicedate: verify.invoiceDate,
        vendorname: verify.customer,
        vendorcode: '',
        vehicleno: vehicleNo,
        lineitems: verify.lineItems,
        cases: verify.cases,
        packs: verify.packs,
        verifiedcases: String(vCases).trim(),
        verifiedpacks: String(vPacks).trim(),
        remarks: vRemarks.trim(),
        po_no: verify.po,
        gross_wt: verify.grossWt,
        qrcode: verify.qrcode,
      });
      const result = resp && resp.result;
      if (result === 'success') {
        setInvoices(prev => [
          ...prev,
          {
            invoiceNo: verify.invoiceNo,
            cases: verify.cases,
            packs: verify.packs,
            vCases: String(vCases).trim(),
            vPacks: String(vPacks).trim(),
          },
        ]);
        setVerify(null);
      } else if (result === 'duplicate') {
        Alert.alert('Already Posted', (resp && resp.message) || 'Invoice Already Posted Earlier. It is duplicate.');
        setVerify(null); // not added to the list
      } else {
        Alert.alert('Save Failed', (resp && resp.message) || 'Invoice Data Insert Failed');
      }
    } catch (e) {
      if (e && e.sessionExpired) return;
      Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setSaving(false);
    }
  };

  // ---- release the vehicle (OUT) ------------------------------------------
  const doRelease = async () => {
    setReleasing(true);
    try {
      const resp = await apiPost(ENDPOINTS.outwardVehicleOut, {
        employee_id: loginUserId,
        inwardrefno: inwardId,
      });
      const result = resp && resp.result;
      if (result === 'success' || result === 'already') {
        Alert.alert(
          result === 'already' ? 'Already Out' : 'Vehicle Released',
          (resp && resp.message) || 'Vehicle Outward Updated Successfully',
        );
        // reset for the next vehicle
        setInwardId(null);
        setVehicleNo('');
        setInvoices([]);
        if (loginUserId) loadVehicles(loginUserId);
      } else {
        Alert.alert('Release Failed', (resp && resp.message) || 'Vehicle Outward could not be updated.');
      }
    } catch (e) {
      if (e && e.sessionExpired) return;
      Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setReleasing(false);
    }
  };

  const confirmRelease = () => {
    if (!inwardId) return;
    const count = invoices.length;
    Alert.alert(
      'Release Vehicle?',
      `Gate-out ${vehicleNo}?\n${count} invoice${count === 1 ? '' : 's'} verified.` +
        (count === 0 ? '\n\nNo invoices were scanned for this vehicle.' : ''),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Release', style: 'destructive', onPress: doRelease },
      ],
    );
  };

  const canScan = !!inwardId && !saving && !releasing;

  // ===========================================================================
  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {/* Vehicle picker */}
          <View style={styles.card}>
            <View style={styles.cardHeadRow}>
              <Text style={styles.cardTitle}>Select Vehicle</Text>
              {plant ? <Text style={styles.plantTag}>{plant}</Text> : null}
            </View>
            {loadingVehicles ? (
              <View style={styles.loadingRow}>
                <ActivityIndicator color={COLORS.primaryRed} />
                <Text style={styles.loadingText}>Loading gated-in vehicles…</Text>
              </View>
            ) : (
              <SelectField
                data={vehicles}
                value={inwardId}
                placeholder={vehicles.length ? 'Tap to choose a vehicle' : 'No gated-in vehicles'}
                onChange={onVehicleChange}
                search
                title="Select Vehicle"
                searchPlaceholder="Search vehicle no…"
              />
            )}
            {!loadingVehicles ? (
              <Text style={styles.hint}>
                {vehicles.length
                  ? 'Vehicles gated in and not yet out, for your plant.'
                  : 'Nothing to dispatch right now. Pull back later or refresh.'}
              </Text>
            ) : null}
          </View>

          {/* Scan action */}
          <TouchableOpacity
            style={[styles.scanBtn, !canScan && styles.btnDisabled]}
            onPress={() => setScannerOpen(true)}
            disabled={!canScan}
            activeOpacity={0.85}
          >
            <Text style={styles.scanBtnText}>Scan Invoice QR</Text>
          </TouchableOpacity>
          {!inwardId ? <Text style={styles.scanHint}>Choose a vehicle first to enable scanning.</Text> : null}

          {/* Verified invoices */}
          <View style={styles.card}>
            <View style={styles.cardHeadRow}>
              <Text style={styles.cardTitle}>Verified Invoices</Text>
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>{invoices.length} verified</Text>
              </View>
            </View>

            {invoices.length === 0 ? (
              <Text style={styles.emptyText}>No invoices scanned yet for this vehicle.</Text>
            ) : (
              invoices.map((it, i) => (
                <View key={`${it.invoiceNo}-${i}`} style={styles.invRow}>
                  <View style={styles.invTick}>
                    <Text style={styles.invTickText}>✓</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.invNo} numberOfLines={1}>{it.invoiceNo}</Text>
                    <Text style={styles.invMeta}>
                      Invoice: {it.cases || '0'} cs / {it.packs || '0'} pk   ·   Verified: {it.vCases} cs / {it.vPacks} pk
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>

          {/* Release (OUT) — distinct final action */}
          <TouchableOpacity
            style={[styles.outBtn, (!inwardId || releasing) && styles.btnDisabled]}
            onPress={confirmRelease}
            disabled={!inwardId || releasing}
            activeOpacity={0.85}
          >
            <Text style={styles.outBtnText}>{releasing ? 'Releasing…' : 'Release Vehicle (OUT)'}</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* QR scanner */}
      {scannerOpen && (
        <ScannerBoundary
          onClose={() => setScannerOpen(false)}
          message="The scanner couldn't start on this device. Please try again or contact IT support."
        >
          <QrScanner
            visible
            hint="Align the invoice QR within the frame"
            codeTypes={SCAN_CODE_TYPES}
            onClose={() => setScannerOpen(false)}
            onScanned={onQrScanned}
            onTimeout={() => {
              setScannerOpen(false);
              Alert.alert(MSG.SCAN_TIMEOUT.title, MSG.SCAN_TIMEOUT.message);
            }}
          />
        </ScannerBoundary>
      )}

      {/* Verify-invoice modal */}
      <Modal visible={!!verify} animationType="slide" transparent onRequestClose={() => setVerify(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Verify Invoice</Text>
            {verify ? (
              <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 440 }}>
                <View style={styles.detailBox}>
                  <Detail label="Invoice No" value={verify.invoiceNo} strong />
                  <Detail label="Invoice Date" value={verify.invoiceDate} />
                  <Detail label="Customer" value={verify.customer} />
                  <Detail label="Invoice Vehicle" value={verify.invVehicle} />
                  <Detail label="Line Items" value={verify.lineItems} />
                  <Detail label="Cases / Packs" value={`${verify.cases || '0'} / ${verify.packs || '0'}`} />
                  {verify.po ? <Detail label="PO No" value={verify.po} /> : null}
                  {verify.grossWt ? <Detail label="Gross Wt" value={verify.grossWt} /> : null}
                </View>

                <Text style={styles.inputLabel}>Verified Cases *</Text>
                <TextInput
                  style={styles.input}
                  value={vCases}
                  onChangeText={t => setVCases(t.replace(/[^0-9]/g, ''))}
                  keyboardType="number-pad"
                  placeholder="Re-counted cases"
                  placeholderTextColor="#9AA0AA"
                />

                <Text style={styles.inputLabel}>Verified Packs *</Text>
                <TextInput
                  style={styles.input}
                  value={vPacks}
                  onChangeText={t => setVPacks(t.replace(/[^0-9]/g, ''))}
                  keyboardType="number-pad"
                  placeholder="Re-counted packs"
                  placeholderTextColor="#9AA0AA"
                />

                <Text style={styles.inputLabel}>Remarks *</Text>
                <TextInput
                  style={[styles.input, styles.inputMultiline]}
                  value={vRemarks}
                  onChangeText={t => setVRemarks(t.slice(0, REMARKS_MAX))}
                  placeholder="Remarks"
                  placeholderTextColor="#9AA0AA"
                  multiline
                  maxLength={REMARKS_MAX}
                />
              </ScrollView>
            ) : null}

            <View style={styles.modalBtnRow}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setVerify(null)} disabled={saving}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, saving && styles.btnDisabled]}
                onPress={saveInvoice}
                disabled={saving}
                activeOpacity={0.85}
              >
                <Text style={styles.saveBtnText}>{saving ? 'Saving…' : 'Save Invoice'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {(saving || releasing) && (
        <BrandLoader title="Outward Register" caption={releasing ? 'Releasing vehicle…' : 'Saving invoice…'} />
      )}
    </LinearGradient>
  );
};

const Detail = ({ label, value, strong }) => (
  <View style={styles.detailRow}>
    <Text style={styles.detailLabel}>{label}</Text>
    <Text style={[styles.detailValue, strong && styles.detailValueStrong]} numberOfLines={2}>
      {value || '-'}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  content: { padding: 12, paddingBottom: 40 },
  card: {
    backgroundColor: 'transparent',
    borderRadius: 14,
    padding: 13,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
    marginBottom: 12,
  },
  cardHeadRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: COLORS.muted, textTransform: 'uppercase', letterSpacing: 0.5 },
  plantTag: {
    fontSize: 12, fontWeight: '800', color: COLORS.primaryRed,
    backgroundColor: COLORS.redTint, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 10, overflow: 'hidden',
  },
  hint: { color: COLORS.mediumText, fontSize: 12, marginTop: 8 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
  loadingText: { color: COLORS.mediumText, marginLeft: 10, fontSize: 13 },

  scanBtn: {
    backgroundColor: COLORS.primaryRed, borderRadius: 14, height: 52,
    alignItems: 'center', justifyContent: 'center', marginBottom: 6,
  },
  scanBtnText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  scanHint: { color: COLORS.mediumText, fontSize: 12, marginBottom: 12, textAlign: 'center' },

  countPill: { backgroundColor: COLORS.redTint, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4 },
  countPillText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 12 },
  emptyText: { color: COLORS.mediumText, fontSize: 13, paddingVertical: 8 },
  invRow: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
    borderTopWidth: 1, borderTopColor: COLORS.line,
  },
  invTick: {
    width: 26, height: 26, borderRadius: 13, backgroundColor: '#1f9d55',
    alignItems: 'center', justifyContent: 'center', marginRight: 10,
  },
  invTickText: { color: '#fff', fontWeight: '900', fontSize: 15 },
  invNo: { color: COLORS.darkText, fontWeight: '700', fontSize: 14 },
  invMeta: { color: COLORS.mediumText, fontSize: 12, marginTop: 2 },

  outBtn: {
    backgroundColor: COLORS.redDark, borderRadius: 14, height: 54,
    alignItems: 'center', justifyContent: 'center', marginTop: 4,
  },
  outBtnText: { color: '#fff', fontWeight: '800', fontSize: 16, letterSpacing: 0.3 },
  outHint: { color: COLORS.mediumText, fontSize: 12, marginTop: 8, textAlign: 'center', fontStyle: 'italic' },
  btnDisabled: { opacity: 0.5 },

  // verify modal
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 },
  modalCard: { backgroundColor: '#fff', borderRadius: 16, padding: 16 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: COLORS.darkText, marginBottom: 12 },
  detailBox: {
    borderWidth: 1, borderColor: 'rgba(227,0,27,0.25)', borderRadius: 12,
    padding: 10, backgroundColor: COLORS.redTint, marginBottom: 12,
  },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  detailLabel: { color: COLORS.mediumText, fontSize: 12.5, flex: 0.9 },
  detailValue: { color: COLORS.darkText, fontSize: 12.5, flex: 1.1, textAlign: 'right', fontWeight: '600' },
  detailValueStrong: { fontWeight: '800', color: COLORS.primaryRed },

  inputLabel: { color: COLORS.darkText, fontSize: 12.5, fontWeight: '700', marginBottom: 4, marginTop: 8 },
  input: {
    borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: COLORS.darkText, backgroundColor: '#fff',
  },
  inputMultiline: { minHeight: 56, textAlignVertical: 'top' },

  modalBtnRow: { flexDirection: 'row', marginTop: 14 },
  cancelBtn: {
    flex: 1, marginRight: 8, borderRadius: 12, height: 46, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.4)', backgroundColor: '#fff',
  },
  cancelBtnText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 15 },
  saveBtn: { flex: 1.4, borderRadius: 12, height: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.primaryRed },
  saveBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
});

export default OutwardRegisterScreen;
