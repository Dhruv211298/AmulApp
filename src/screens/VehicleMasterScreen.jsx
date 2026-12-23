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
import { Camera, useCameraDevice } from 'react-native-vision-camera';
import TextRecognition from '@react-native-ml-kit/text-recognition';
import RNFS from 'react-native-fs';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';
import QrScanner from '../components/QrScanner';
import ScannerBoundary from '../components/ScannerBoundary';
import BrandLoader from '../components/BrandLoader';
import LinearGradient from 'react-native-linear-gradient';
import {
  PLATE_ERROR,
  isValidPlate,
  normalizePlate,
  parseVehicleFromOcr,
} from '../utils/plate';

const QR_ICON = require('../assets/qr_scan.png');
const CAMERA_ICON = require('../assets/camera.png');

const SCAN_CODE_TYPES = ['qr', 'ean-13', 'ean-8', 'code-128', 'code-39', 'code-93'];

// The six editable fields (vehicleId is rendered separately with its Load
// button). `required` drives the asterisk + non-empty check; `lookup` marks the
// two type-ahead fields; `ocr` marks the plate field (inline camera button).
const FIELDS = [
  { key: 'vehicleNo', label: 'Vehicle No.', placeholder: 'GJ 07 AB 1234', required: true, ocr: true },
  { key: 'vendorCode', label: 'Vendor Code', placeholder: 'Vendor code', required: true, lookup: 'vendor' },
  { key: 'partyName', label: 'Party/Supplier Name', placeholder: 'Party / supplier name', required: true },
  { key: 'driverName', label: 'Driver Name', placeholder: 'Driver name', required: true },
  { key: 'sectionName', label: 'Section Name', placeholder: 'Section', required: true, lookup: 'section' },
];

const EMPTY_FORM = {
  vehicleId: '',
  vehicleNo: '',
  vendorCode: '',
  partyName: '',
  driverName: '',
  sectionName: '',
};

// Vehicle Master — register / edit the master record a QR sticker points to.
// The numeric vehicleId comes from the sticker (issued by the backend, never
// generated here). Scanning or typing the id + Load fetches the record:
//   found -> EDIT mode (fields populated, still editable)
//   none  -> CREATE mode (blank, enter details)
// Submit upserts the master row. This pairs with the Vehicle In screen, which
// later looks these records up.
const VehicleMasterScreen = () => {
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [editMode, setEditMode] = useState(null); // 'edit' | 'create' | null
  const [note, setNote] = useState('');

  const [sectionId, setSectionId] = useState('');
  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);   // id lookup in flight
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Vendor-code type-ahead.
  const [vendorList, setVendorList] = useState([]);
  const [vendorLoading, setVendorLoading] = useState(false);
  const [showVendor, setShowVendor] = useState(false);
  const vendorTimer = useRef(null);
  const vendorReqId = useRef(0);
  const partyFromVendor = useRef(false);

  // Section-name type-ahead.
  const [sectionList, setSectionList] = useState([]);
  const [sectionLoading, setSectionLoading] = useState(false);
  const [showSection, setShowSection] = useState(false);
  const sectionTimer = useRef(null);
  const sectionReqId = useRef(0);

  // Number-plate OCR camera.
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [hasCamPermission, setHasCamPermission] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(false);
  const camDevice = useCameraDevice(isFrontCamera ? 'front' : 'back');
  const camRef = useRef(null);


  // Resolve session context once on mount.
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
      setSectionId((sec || '').toString().trim());
      setDeviceId((dev || '').toString().trim());
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Camera permission once on mount (non-fatal).
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const status = await Camera.requestCameraPermission();
        if (mounted) setHasCamPermission(status === 'granted' || status === 'authorized');
      } catch (e) {}
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => () => {
    if (vendorTimer.current) clearTimeout(vendorTimer.current);
    if (sectionTimer.current) clearTimeout(sectionTimer.current);
  }, []);

  // Every text field is forced to UPPER CASE as the guard types.
  const setField = useCallback((key, value) => {
    const v = String(value || '').toUpperCase();
    if (key === 'partyName') partyFromVendor.current = false;
    setForm(prev => ({ ...prev, [key]: v }));
    setErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }, []);

  const hideVendorList = useCallback(() => {
    if (vendorTimer.current) { clearTimeout(vendorTimer.current); vendorTimer.current = null; }
    vendorReqId.current++;
    setShowVendor(false);
    setVendorLoading(false);
    setVendorList([]);
  }, []);

  const hideSectionList = useCallback(() => {
    if (sectionTimer.current) { clearTimeout(sectionTimer.current); sectionTimer.current = null; }
    sectionReqId.current++;
    setShowSection(false);
    setSectionLoading(false);
    setSectionList([]);
  }, []);

  const resetAll = useCallback(() => {
    setForm(EMPTY_FORM);
    setErrors({});
    setEditMode(null);
    setNote('');
    partyFromVendor.current = false;
    hideVendorList();
    hideSectionList();
  }, [hideVendorList, hideSectionList]);

  // ----- Vendor-code type-ahead -------------------------------------------
  const searchVendors = async term => {
    const reqId = ++vendorReqId.current;
    try {
      const resp = await apiPost(ENDPOINTS.vendorList, { q: term });
      if (reqId !== vendorReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setVendorList(rows);
    } catch (e) {
      if (reqId === vendorReqId.current) setVendorList([]);
    } finally {
      if (reqId === vendorReqId.current) setVendorLoading(false);
    }
  };

  const onVendorChange = text => {
    setField('vendorCode', text);
    const term = String(text || '').toUpperCase().trim();
    if (vendorTimer.current) clearTimeout(vendorTimer.current);
    if (!term) {
      if (partyFromVendor.current) {
        partyFromVendor.current = false;
        setForm(prev => ({ ...prev, partyName: '' }));
      }
      setShowVendor(false);
      setVendorList([]);
      setVendorLoading(false);
      vendorReqId.current++;
      return;
    }
    setShowVendor(true);
    setVendorLoading(true);
    vendorTimer.current = setTimeout(() => searchVendors(term), 300);
  };

  const pickVendor = v => {
    const code = String(v.vn_code || '').toUpperCase().trim();
    const name = String(v.vn_name || '').toUpperCase().trim();
    setForm(prev => ({ ...prev, vendorCode: code, partyName: name }));
    setErrors(prev => ({ ...prev, vendorCode: undefined, partyName: undefined }));
    partyFromVendor.current = true;
    hideVendorList();
  };

  // ----- Section-name type-ahead ------------------------------------------
  const searchSections = async term => {
    const reqId = ++sectionReqId.current;
    try {
      const resp = await apiPost(ENDPOINTS.sectionList, { q: term, userid: loginUserId });
      if (reqId !== sectionReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setSectionList(rows);
    } catch (e) {
      if (reqId === sectionReqId.current) setSectionList([]);
    } finally {
      if (reqId === sectionReqId.current) setSectionLoading(false);
    }
  };

  const onSectionChange = text => {
    setField('sectionName', text);
    const term = String(text || '').toUpperCase().trim();
    if (sectionTimer.current) clearTimeout(sectionTimer.current);
    if (!term) {
      setShowSection(false);
      setSectionList([]);
      setSectionLoading(false);
      sectionReqId.current++;
      return;
    }
    setShowSection(true);
    setSectionLoading(true);
    sectionTimer.current = setTimeout(() => searchSections(term), 300);
  };

  const pickSection = s => {
    const val = String(s.act_value || s.display_name || '').toUpperCase().trim();
    setForm(prev => ({ ...prev, sectionName: val }));
    setErrors(prev => ({ ...prev, sectionName: undefined }));
    hideSectionList();
  };

  // ----- Vehicle id load (populated only by scanning the sticker) ---------
  const loadVehicle = async idArg => {
    const id = String(
      typeof idArg === 'string' || typeof idArg === 'number' ? idArg : form.vehicleId,
    ).trim();
    if (!/^\d+$/.test(id) || parseInt(id, 10) <= 0) {
      setErrors(prev => ({ ...prev, vehicleId: 'Enter a valid vehicle id (positive number).' }));
      return;
    }
    setIsLoading(true);
    try {
      const rows = await apiPost(ENDPOINTS.vehicleData, { vehicle_id: id });
      const record = Array.isArray(rows) && rows.length ? rows[0] : null;
      hideVendorList();
      hideSectionList();
      partyFromVendor.current = false;
      if (record) {
        // EDIT mode — populate, keep editable.
        setForm({
          vehicleId: id,
          vehicleNo: (record.vc_vehicle_no || '').toString().trim().toUpperCase(),
          vendorCode: (record.vc_vendor_code || '').toString().trim().toUpperCase(),
          partyName: (record.vc_party_name || '').toString().trim().toUpperCase(),
          driverName: (record.vc_driver_name || '').toString().trim().toUpperCase(),
          sectionName: (record.vc_section_name || '').toString().trim().toUpperCase(),
        });
        setErrors({});
        setEditMode('edit');
        setNote('');
      } else {
        // CREATE mode — blank, keep the id.
        setForm({ ...EMPTY_FORM, vehicleId: id });
        setErrors({});
        setEditMode('create');
        setNote('New vehicle — enter details.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setIsLoading(false);
    }
  };

  const onQrScanned = async scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    // The master sticker encodes the numeric vehicle id.
    const digits = raw.replace(/[^0-9]/g, '');
    if (!digits) {
      Alert.alert('Invalid sticker', 'This QR code does not contain a vehicle id.');
      return;
    }
    setForm(prev => ({ ...prev, vehicleId: digits }));
    await loadVehicle(digits);
  };

  // ----- Number-plate OCR -------------------------------------------------
  const openPlateOcr = async () => {
    if (!hasCamPermission) {
      try {
        const status = await Camera.requestCameraPermission();
        setHasCamPermission(status === 'granted' || status === 'authorized');
      } catch (e) {}
    }
    setOcrOpen(true);
  };

  const capturePlate = async () => {
    if (!camRef.current) return;
    let originalPath = '';
    try {
      const photo = await camRef.current.takePhoto({ qualityPrioritization: 'quality' });
      originalPath = photo.path.replace('file://', '');
    } catch (e) {
      Alert.alert('Camera', 'Could not capture the photo. Please try again.');
      return;
    }
    setOcrOpen(false);
    setOcrBusy(true);
    try {
      const result = await TextRecognition.recognize('file://' + originalPath);
      const val = parseVehicleFromOcr(result);
      if (!val) {
        Alert.alert(
          'Vehicle Number Not Read',
          'Could not read a valid vehicle number from the image. Please try again or enter it manually.',
        );
      } else {
        setForm(prev => ({ ...prev, vehicleNo: normalizePlate(val) }));
        setErrors(prev => ({ ...prev, vehicleNo: undefined }));
      }
    } catch (e) {
      Alert.alert(
        'Vehicle Number Not Read',
        'Could not read the vehicle number. Please try again or enter it manually.',
      );
    } finally {
      try { await RNFS.unlink(originalPath); } catch (e2) {}
      setOcrBusy(false);
    }
  };

  // ----- Validation + submit ----------------------------------------------
  const validate = () => {
    const next = {};
    const id = String(form.vehicleId || '').trim();
    if (!id) next.vehicleId = 'Vehicle id is required';
    else if (!/^\d+$/.test(id) || parseInt(id, 10) <= 0) {
      next.vehicleId = 'Enter a valid vehicle id (positive number).';
    }
    FIELDS.forEach(f => {
      if (f.required && !String(form[f.key] || '').trim()) {
        next[f.key] = `${f.label.replace(/\.$/, '')} is required`;
      }
    });
    if (String(form.vehicleNo || '').trim() && !isValidPlate(form.vehicleNo)) {
      next.vehicleNo = PLATE_ERROR;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!validate()) return;

    const payload = {
      vehicleid: String(form.vehicleId).trim(),
      vehicleno: normalizePlate(form.vehicleNo),
      vendorcode: form.vendorCode.trim(),
      partyname: form.partyName.trim(),
      drivername: form.driverName.trim(),
      sectionname: form.sectionName.trim(),
      remarks: '', // unused by the master endpoint
      userid: loginUserId,
      sectionid: sectionId,
      imei: deviceId,
    };

    setIsSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.vehicleMaster, payload);
      const ok = resp && String(resp.status).toLowerCase() === 'ok';
      const msg = (resp && resp.message) || (ok ? 'Saved' : 'Could not save.');
      if (ok) {
        Alert.alert('Success', msg, [{ text: 'OK', onPress: resetAll }]);
      } else {
        Alert.alert('Could not save', msg);
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // ----- Field renderer ----------------------------------------------------
  const renderField = f => {
    const err = errors[f.key];
    return (
      <View key={f.key} style={styles.fieldGap}>
        <Text style={styles.label}>
          {f.label} {f.required ? <Text style={styles.req}>*</Text> : null}
        </Text>

        {f.ocr ? (
          <View style={styles.vehicleRow}>
            <TextInput
              style={[styles.input, styles.inputFlex, err && styles.inputError]}
              value={form[f.key]}
              onChangeText={t => setField(f.key, t)}
              placeholder={f.placeholder}
              placeholderTextColor="#9AA0AA"
              autoCapitalize="characters"
              autoCorrect={false}
              accessibilityLabel={f.label}
            />
            <TouchableOpacity
              style={styles.inlineOcrBtn}
              onPress={openPlateOcr}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Scan vehicle number plate with camera"
            >
              <Image source={CAMERA_ICON} style={styles.inlineOcrIcon} />
              <Text style={styles.inlineOcrText}>Scan</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TextInput
            style={[styles.input, err && styles.inputError]}
            value={form[f.key]}
            onChangeText={t =>
              f.lookup === 'vendor'
                ? onVendorChange(t)
                : f.lookup === 'section'
                ? onSectionChange(t)
                : setField(f.key, t)
            }
            placeholder={f.placeholder}
            placeholderTextColor="#9AA0AA"
            autoCapitalize="characters"
            autoCorrect={false}
            accessibilityLabel={f.label}
          />
        )}

        {/* Vendor-code suggestions */}
        {f.lookup === 'vendor' && showVendor ? (
          <View style={styles.suggestBox}>
            {vendorLoading ? (
              <View style={styles.suggestLoading}>
                <ActivityIndicator size="small" color={COLORS.primaryRed} />
                <Text style={styles.suggestLoadingText}>Searching…</Text>
              </View>
            ) : vendorList.length ? (
              vendorList.map((v, i) => (
                <TouchableOpacity
                  key={`${v.vn_code || ''}-${i}`}
                  style={[styles.suggestRow, i > 0 && styles.suggestDivider]}
                  onPress={() => pickVendor(v)}
                  activeOpacity={0.7}
                >
                  <Text style={styles.suggestCode}>{v.vn_code}</Text>
                  <Text style={styles.suggestName} numberOfLines={1}>{v.vn_name}</Text>
                </TouchableOpacity>
              ))
            ) : (
              <Text style={styles.suggestEmpty}>No matching vendor</Text>
            )}
          </View>
        ) : null}

        {/* Section suggestions */}
        {f.lookup === 'section' && showSection ? (
          <View style={styles.suggestBox}>
            {sectionLoading ? (
              <View style={styles.suggestLoading}>
                <ActivityIndicator size="small" color={COLORS.primaryRed} />
                <Text style={styles.suggestLoadingText}>Searching…</Text>
              </View>
            ) : sectionList.length ? (
              sectionList.map((s, i) => (
                <TouchableOpacity
                  key={`${s.act_value || ''}-${i}`}
                  style={[styles.suggestRow, i > 0 && styles.suggestDivider]}
                  onPress={() => pickSection(s)}
                  activeOpacity={0.7}
                >
                  <Text style={styles.suggestCode} numberOfLines={1}>
                    {s.display_name || s.act_value}
                  </Text>
                </TouchableOpacity>
              ))
            ) : (
              <Text style={styles.suggestEmpty}>No matching section</Text>
            )}
          </View>
        ) : null}

        {err ? <Text style={styles.errorText}>{err}</Text> : null}
      </View>
    );
  };

  const idErr = errors.vehicleId;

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
        {/* ---------- Scan ---------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Vehicle Master</Text>
          <Text style={styles.cardSub}>
            Scan the vehicle sticker, or enter the vehicle id and tap Load.
          </Text>
          <TouchableOpacity
            style={[styles.scanBtn, isLoading && { opacity: 0.6 }]}
            onPress={() => setIsScannerOpen(true)}
            disabled={isLoading}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Scan vehicle sticker"
          >
            <Image source={QR_ICON} style={styles.qrImg} />
            <Text style={styles.scanBtnText}>Scan</Text>
          </TouchableOpacity>
        </View>

        {/* ---------- Form ---------- */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>Vehicle Details</Text>
            <TouchableOpacity
              onPress={resetAll}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear the form"
            >
              <Text style={styles.clearLink}>Clear</Text>
            </TouchableOpacity>
          </View>

          {editMode === 'edit' ? (
            <View style={styles.bannerEdit}>
              <Text style={styles.bannerEditText}>Editing existing vehicle</Text>
            </View>
          ) : null}

          {/* Vehicle Id — read-only, filled by scanning the sticker */}
          <Text style={styles.label}>
            Vehicle Id <Text style={styles.req}>*</Text>
          </Text>
          <TextInput
            style={[styles.input, styles.inputLocked, idErr && styles.inputError]}
            value={form.vehicleId}
            editable={false}
            placeholder="Scan the sticker to load"
            placeholderTextColor="#9AA0AA"
            accessibilityLabel="Vehicle id (scanned)"
          />
          {isLoading ? (
            <View style={styles.idBusyRow}>
              <ActivityIndicator size="small" color={COLORS.primaryRed} />
              <Text style={styles.idBusyText}>Loading…</Text>
            </View>
          ) : note ? (
            <Text style={styles.note}>{note}</Text>
          ) : null}
          {idErr ? <Text style={styles.errorText}>{idErr}</Text> : null}

          {FIELDS.map(renderField)}

          <TouchableOpacity
            style={[styles.button, isSubmitting && { opacity: 0.6 }]}
            onPress={submit}
            disabled={isSubmitting}
            activeOpacity={0.85}
          >
            {isSubmitting ? (
              <View style={styles.btnBusyRow}>
                <ActivityIndicator color="#FFFFFF" />
                <Text style={styles.btnBusyText}>Saving…</Text>
              </View>
            ) : (
              <Text style={styles.buttonText}>{editMode === 'edit' ? 'Update' : 'Save'}</Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>

      {isScannerOpen && (
        <ScannerBoundary
          onClose={() => setIsScannerOpen(false)}
          message="The scanner couldn't start on this device. Please try again or contact IT support."
        >
          <QrScanner
            visible
            hint="Align the vehicle sticker within the frame"
            codeTypes={SCAN_CODE_TYPES}
            onClose={() => setIsScannerOpen(false)}
            onScanned={onQrScanned}
            onTimeout={() => {
              setIsScannerOpen(false);
              Alert.alert(MSG.SCAN_TIMEOUT.title, MSG.SCAN_TIMEOUT.message);
            }}
          />
        </ScannerBoundary>
      )}

      {ocrBusy ? <BrandLoader title="Vehicle Master" caption="Reading vehicle number…" /> : null}

      {ocrOpen ? (
        !camDevice || !hasCamPermission ? (
          <View style={[styles.camOverlay, styles.camFallback]}>
            <Text style={styles.camFallbackText}>
              {hasCamPermission ? 'No camera available on this device.' : 'Camera permission is required.'}
            </Text>
            <TouchableOpacity style={styles.camClose} onPress={() => setOcrOpen(false)}>
              <Text style={styles.camCloseText}>Close</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.camOverlay}>
            <Camera ref={camRef} style={StyleSheet.absoluteFill} device={camDevice} isActive photo />
            <View style={styles.camHint}>
              <Text style={styles.camHintText}>Fill the frame with the number plate</Text>
            </View>
            <View style={styles.camBar}>
              <TouchableOpacity onPress={() => setOcrOpen(false)} style={styles.camSideBtn}>
                <Text style={styles.camSideText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={capturePlate} style={styles.shutter} activeOpacity={0.8}>
                <Image source={CAMERA_ICON} style={styles.shutterIcon} resizeMode="contain" />
                <Text style={styles.shutterText}>Capture</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setIsFrontCamera(p => !p)} style={styles.camSideBtn}>
                <Text style={styles.camSideText}>Flip</Text>
              </TouchableOpacity>
            </View>
          </View>
        )
      ) : null}
      </KeyboardAvoidingView>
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
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  clearLink: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 13, marginBottom: 6 },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  cardSub: { color: COLORS.mediumText, fontSize: 12.5, marginBottom: 9, lineHeight: 16 },
  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5 },
  req: { color: COLORS.primaryRed, fontWeight: '800' },
  fieldGap: { marginTop: 11 },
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
  note: { color: COLORS.mediumText, fontSize: 12.5, marginTop: 8, fontStyle: 'italic' },

  bannerEdit: {
    backgroundColor: '#FDECEC',
    borderRadius: 10,
    paddingVertical: 7,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  bannerEditText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 12.5 },

  // Vendor / section suggestion dropdown
  suggestBox: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  suggestRow: { paddingHorizontal: 12, paddingVertical: 11 },
  suggestDivider: { borderTopWidth: 1, borderTopColor: COLORS.line },
  suggestCode: { fontSize: 14, fontWeight: '800', color: COLORS.darkText },
  suggestName: { fontSize: 13, color: COLORS.mediumText, marginTop: 2 },
  suggestLoading: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 12 },
  suggestLoadingText: { marginLeft: 8, color: COLORS.muted, fontSize: 13 },
  suggestEmpty: { paddingHorizontal: 12, paddingVertical: 12, color: COLORS.muted, fontSize: 13 },

  // Scan sticker button
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 12,
    height: 44,
  },
  scanBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15, marginLeft: 8 },
  qrImg: { width: 19, height: 19, tintColor: '#FFFFFF' },

  // Vehicle id row + Load / inline OCR
  vehicleRow: { flexDirection: 'row', alignItems: 'stretch' },
  inputFlex: { flex: 1 },
  inputLocked: { backgroundColor: '#F3F4F6', color: COLORS.mediumText },
  idBusyRow: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  idBusyText: { marginLeft: 8, color: COLORS.muted, fontSize: 13 },
  inlineOcrBtn: {
    marginLeft: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primaryRed,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
  inlineOcrIcon: { width: 20, height: 20, tintColor: '#FFFFFF' },
  inlineOcrText: { color: '#FFFFFF', fontWeight: '700', fontSize: 11, marginTop: 2 },

  button: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 14,
  },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },

  // OCR camera overlay
  camOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: '#000', zIndex: 1000, elevation: 1000,
  },
  camFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  camFallbackText: { color: '#FFFFFF', fontSize: 15, textAlign: 'center', marginBottom: 20 },
  camClose: { backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingVertical: 12, paddingHorizontal: 30 },
  camCloseText: { color: '#FFFFFF', fontWeight: '700' },
  camHint: { position: 'absolute', top: 60, left: 0, right: 0, alignItems: 'center' },
  camHintText: {
    color: '#FFFFFF', fontSize: 14, fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20,
  },
  camBar: {
    position: 'absolute', bottom: 36, left: 0, right: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 24,
  },
  camSideBtn: { padding: 12 },
  camSideText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  shutter: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.primaryRed,
    paddingVertical: 14, paddingHorizontal: 28, borderRadius: 50,
  },
  shutterIcon: { width: 20, height: 20, tintColor: '#FFFFFF' },
  shutterText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15, marginLeft: 9 },
});

export default VehicleMasterScreen;
