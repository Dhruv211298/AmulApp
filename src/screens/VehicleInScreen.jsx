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
  Modal,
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
import Svg, { Path } from 'react-native-svg';
import useSafeTopInset from '../hooks/useSafeTopInset';
import useResponsive from '../hooks/useResponsive';

const QR_ICON = require('../assets/qr_scan.png');
const CAMERA_ICON = require('../assets/camera.png');

// Flip-camera glyph for the scanner's flip pill (same vector RMI / QrScanner use).
const FlipCameraIcon = ({ size = 16, color = '#FFFFFF' }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <Path d="M23 4v6h-6M1 20v-6h6" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    <Path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);

// Vendor/loading-slip tags are often printed as 1D barcodes, so accept the
// common linear symbologies alongside QR — same set the other scan screens use.
const SCAN_CODE_TYPES = ['qr', 'ean-13', 'ean-8', 'code-128', 'code-39', 'code-93'];

// ---------------------------------------------------------------------------
// Plate validation — kept identical to the DIL Entry rule so the whole app
// agrees on what a valid vehicle number is. DIL Entry stores it with NO spaces;
// this gate screen keeps the spaced display format ("XX 00 XX 0000"), so we
// validate the SPACE-STRIPPED value against the DIL regex and only re-insert
// the spaces for display/storage.
//
// DIL Entry: /^(?:[A-Z]{2}[0-9]{2}[A-HJ-NP-Z]{1,2}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-HJ-NP-Z]{1,2})$/
//   STANDARD : 2 letters | 2 digits | 1-2 series letters (no I/O) | 4 digits
//   BH-SERIES: 2 digits  | "BH"     | 4 digits | 1-2 series letters (no I/O)
// ---------------------------------------------------------------------------
export const PLATE_RE_STANDARD = /^([A-Z]{2})([0-9]{2})([A-HJ-NP-Z]{1,2})([0-9]{4})$/;
export const PLATE_RE_BH = /^([0-9]{2})(BH)([0-9]{4})([A-HJ-NP-Z]{1,2})$/;
export const PLATE_ERROR = 'Required format: XX 00 XX 0000 (e.g. GJ 07 AB 1234)';

// Strip everything but A-Z/0-9 and upper-case -> the DIL "no-space" form.
const toCompactPlate = raw =>
  String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Valid if the compact form matches the DIL rule (accepts the plate typed with
// spaces, hyphens, or run together — same as DIL, which has no spaces).
export const isValidPlate = raw => {
  const c = toCompactPlate(raw);
  return PLATE_RE_STANDARD.test(c) || PLATE_RE_BH.test(c);
};

// Canonical value for THIS screen: the spaced form "XX 00 XX 0000". Falls back
// to a trimmed/upper-cased value if the input isn't a recognised plate shape.
export const normalizePlate = raw => {
  const c = toCompactPlate(raw);
  let m = c.match(PLATE_RE_STANDARD);
  if (m) return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  m = c.match(PLATE_RE_BH);
  if (m) return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  return String(raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
};

// Mirror the web "secure textarea": block these characters and strip newlines
// as the user types (same set used on the web pages). The counter below is
// colour-coded the same way (grey -> orange at 90% -> red at the limit).
const REMARKS_BLOCKED = /['";%*()<>\[\]{}|\\@$&+=~`^#]/g;
const sanitizeRemarks = (text, maxLen) =>
  String(text || '')
    .replace(/[\r\n]+/g, '') // block Enter / newlines
    .replace(REMARKS_BLOCKED, '')
    .slice(0, maxLen || 30);

// Noise words printed on Indian plates that are never part of the number
// (the "IND" hologram, etc.). Same list as DIL Entry.
const VEHICLE_OCR_NOISE = ['IND', 'INDIA'];

// parseVehicleFromOcr() — pull a valid registration number out of an ML Kit
// text-recognition result (ported from DIL Entry). A plate is often split
// across lines ("GJ01" / "AB" / "1234"), so each line is compacted and we test
// single lines AND joins of adjacent lines against the plate rule; the longest
// valid hit wins. Returns '' when nothing valid was read.
const parseVehicleFromOcr = result => {
  if (!result) return '';
  const raw = [];
  const blocks = result.blocks || [];
  blocks.forEach(b =>
    (b.lines || []).forEach(l => {
      const c = String(l.text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c && VEHICLE_OCR_NOISE.indexOf(c) === -1) raw.push(c);
    }),
  );
  if (raw.length === 0 && result.text) {
    String(result.text).split(/\s+/).forEach(w => {
      const c = w.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c && VEHICLE_OCR_NOISE.indexOf(c) === -1) raw.push(c);
    });
  }
  const cand = [];
  for (let i = 0; i < raw.length; i++) {
    let joined = '';
    for (let j = i; j < raw.length && j < i + 4; j++) {
      joined += raw[j];
      cand.push(joined);
    }
  }
  cand.push(raw.join(''));
  const hits = cand.filter(c => isValidPlate(c)); // same rule as DIL (compact)
  if (hits.length === 0) return '';
  hits.sort((a, b) => b.length - a.length);
  return hits[0];
};

// ---- "Add more details" (optional) --------------------------------------
// A checkbox after Remarks reveals Order No + Material Description, each
// fillable by typing OR by the Returnable-Material-Inward style document scan
// (OCR the challan/order -> tap a line chip into the selected field).
//   Order No           -> stored in FVARCHAR0005 (shares the column with Vendor
//                         Code; Order No WINS when it is non-empty).
//   Material Description-> stored in FVARCHAR0008 (its own free column).
const ORDER_MAX = 50;   // FVARCHAR0005 is shared with the (short) vendor code
const DESC_MAX  = 100;  // keep within FVARCHAR0008; adjust with the column size

// Turn an ML Kit result into a de-duplicated list of text LINES (the chips the
// guard taps to fill a field). Ported from Returnable Material Inward.
const linesFromOcr = result => {
  const out = [];
  const seen = {};
  const push = t => {
    const s = String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
    if (s && !seen[s.toLowerCase()]) { seen[s.toLowerCase()] = 1; out.push(s); }
  };
  if (result) {
    (result.blocks || []).forEach(b => (b.lines || []).forEach(l => push(l.text)));
    if (out.length === 0 && result.text) String(result.text).split(/\r?\n/).forEach(push);
  }
  return out;
};

// The six form fields in display order. `required` drives both the asterisk and
// the non-empty validation; `lockable` marks the ones a scan can fill+lock.
const FIELDS = [
  { key: 'vehicleNo', label: 'Vehicle No.', placeholder: 'GJ 07 AB 1234', required: true, autoCap: 'characters' },
  { key: 'vendorCode', label: 'Vendor Code', placeholder: 'Vendor code', required: true, autoCap: 'characters' },
  { key: 'partyName', label: 'Party/Supplier Name', placeholder: 'Party / supplier name', required: true, autoCap: 'words' },
  { key: 'driverName', label: 'Driver Name', placeholder: 'Driver name', required: true, autoCap: 'words' },
  { key: 'sectionName', label: 'Section Name', placeholder: 'Section', required: true, autoCap: 'words' },
  { key: 'remarks', label: 'Remarks', placeholder: 'Optional', required: false, autoCap: 'sentences', multiline: true, maxLen: 30 },
];

const EMPTY_FORM = {
  vehicleNo: '',
  partyName: '',
  vendorCode: '',
  driverName: '',
  sectionName: '',
  remarks: '',
  orderNo: '',       // optional — "Add more details"; shares FVARCHAR0005
  materialDesc: '',  // optional — "Add more details"; FVARCHAR0008
};

// Vehicle Inward ("Vehicle In") — gate entry logged by a security guard.
//   Scan a vendor/loading-slip tag (LS;...) -> fills vendor/party/section and
//   locks them, guard types the plate; OR scan a vehicle tag -> looks the
//   vehicle up: a known vehicle fills+locks everything, an unknown one leaves
//   a blank editable form ("New vehicle"). A guard can also type everything
//   manually with no scan. Submit logs one inward event on the server.
const VehicleInScreen = () => {
  const [form, setForm] = useState(EMPTY_FORM);
  // Which fields are read-only right now (filled by a scan).
  const [locked, setLocked] = useState({});
  // Per-field inline error text.
  const [errors, setErrors] = useState({});

  const [sectionId, setSectionId] = useState(''); // server section id, never shown
  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isResolving, setIsResolving] = useState(false); // vehicle lookup in flight
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [note, setNote] = useState(''); // small hint under the Vehicle No. card

  // Number-plate OCR camera (ported from DIL Entry). The same camera overlay is
  // reused for the optional "Scan Document" (Order No / Material Description);
  // camMode decides what a capture does: 'plate' -> read a plate, 'doc' -> read
  // the whole document into tap-assign line chips.
  const [ocrOpen, setOcrOpen] = useState(false);   // camera overlay visible
  const [ocrBusy, setOcrBusy] = useState(false);   // recognizing the captured image
  const [camMode, setCamMode] = useState('plate'); // 'plate' | 'doc'
  const [hasCamPermission, setHasCamPermission] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(false);
  const backDevice = useCameraDevice('back');
  const frontDevice = useCameraDevice('front');
  const camDevice = isFrontCamera ? frontDevice : backDevice;
  const canFlip = !!backDevice && !!frontDevice;
  const camRef = useRef(null);

  // Safe-area + responsive sizing for the full-screen scanner (matches RMI).
  const topInset = useSafeTopInset();
  const { shortEdge, scale } = useResponsive();
  const camFrameW = Math.round(Math.min(scale(300), shortEdge * 0.86));
  const camFrameH = Math.round(camFrameW * 1.2);
  const camCorner = Math.round(camFrameW * 0.12);

  // "Add more details" (optional Order No + Material Description).
  const [moreDetails, setMoreDetails] = useState(false); // checkbox state
  const [docChips, setDocChips] = useState([]);          // scanned text lines
  const [activeDetail, setActiveDetail] = useState(null); // 'orderNo' | 'materialDesc'

  // Vendor-code type-ahead (suggestions from Mst_Vendor).
  const [vendorList, setVendorList] = useState([]);
  const [vendorLoading, setVendorLoading] = useState(false);
  const [showVendor, setShowVendor] = useState(false);
  const vendorTimer = useRef(null); // debounce handle
  const vendorReqId = useRef(0);    // guards against out-of-order responses
  // True while Party Name holds a value that was auto-filled from a vendor pick
  // (so clearing the code clears that name too). Reset the moment the guard
  // edits Party Name themselves.
  const partyFromVendor = useRef(false);

  // Section-name type-ahead (suggestions scoped to the guard's region).
  const [sectionList, setSectionList] = useState([]);
  const [sectionLoading, setSectionLoading] = useState(false);
  const [showSection, setShowSection] = useState(false);
  const sectionTimer = useRef(null);
  const sectionReqId = useRef(0);

  const vehicleRef = useRef(null);

  // Resolve session context once on mount:
  //   userId   -> logged-in guard (sent as userid, and matched by the token guard)
  //   deviceId -> stable device id (sent as imei -> vc_create_ip)
  //   sectionId-> server section no, already resolved at login/token refresh and
  //               held in storage (KEYS.sectionNo) — this is the "getSection"
  //               value the screen holds in state and sends on submit.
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

  // Every field is forced to UPPER CASE as the guard types.
  const setField = useCallback((key, value) => {
    const v = String(value || '').toUpperCase();
    // Typing into Party Name decouples it from the vendor pick, so a later
    // code-clear won't wipe what the guard entered by hand.
    if (key === 'partyName') partyFromVendor.current = false;
    setForm(prev => ({ ...prev, [key]: v }));
    // Clear a field's error as soon as the guard edits it.
    setErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }, []);

  const hideVendorList = useCallback(() => {
    if (vendorTimer.current) {
      clearTimeout(vendorTimer.current);
      vendorTimer.current = null;
    }
    vendorReqId.current++; // invalidate any in-flight response
    setShowVendor(false);
    setVendorLoading(false);
    setVendorList([]);
  }, []);

  const hideSectionList = useCallback(() => {
    if (sectionTimer.current) {
      clearTimeout(sectionTimer.current);
      sectionTimer.current = null;
    }
    sectionReqId.current++;
    setShowSection(false);
    setSectionLoading(false);
    setSectionList([]);
  }, []);

  const resetAll = useCallback(() => {
    setForm(EMPTY_FORM);
    setLocked({});
    setErrors({});
    setNote('');
    setMoreDetails(false);
    setDocChips([]);
    setActiveDetail(null);
    partyFromVendor.current = false;
    hideVendorList();
    hideSectionList();
  }, [hideVendorList, hideSectionList]);

  // Clean up the debounce timers on unmount.
  useEffect(() => () => {
    if (vendorTimer.current) clearTimeout(vendorTimer.current);
    if (sectionTimer.current) clearTimeout(sectionTimer.current);
  }, []);

  // Ask for camera permission once on mount (v4 returns 'granted', v3
  // 'authorized'). Non-fatal — the OCR overlay shows a prompt if denied.
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const status = await Camera.requestCameraPermission();
        if (mounted) {
          setHasCamPermission(status === 'granted' || status === 'authorized');
        }
      } catch (e) {}
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // ----- Vendor-code type-ahead --------------------------------------------
  // Query Mst_Vendor for codes/names matching what the guard has typed, with a
  // short debounce. Stale responses are dropped via vendorReqId so a slow
  // earlier reply can't overwrite a newer one.
  const searchVendors = async term => {
    const reqId = ++vendorReqId.current;
    try {
      const resp = await apiPost(ENDPOINTS.vendorList, { q: term });
      if (reqId !== vendorReqId.current) return; // superseded
      const rows = resp && Array.isArray(resp.data)
        ? resp.data
        : Array.isArray(resp)
        ? resp
        : [];
      setVendorList(rows);
    } catch (e) {
      if (reqId === vendorReqId.current) setVendorList([]);
      // A vendor-search failure is non-blocking: the guard can still type the
      // code manually, so no alert is shown.
    } finally {
      if (reqId === vendorReqId.current) setVendorLoading(false);
    }
  };

  const onVendorChange = text => {
    setField('vendorCode', text); // setField upper-cases it
    const term = String(text || '').toUpperCase().trim();
    if (vendorTimer.current) clearTimeout(vendorTimer.current);
    if (!term) {
      // Code cleared -> also clear the vendor name it filled in (only that one;
      // a hand-typed party name is left alone because the flag is false).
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

  // Pick a vendor from the list -> fill code + party (vendor) name.
  const pickVendor = v => {
    const code = String(v.vn_code || '').toUpperCase().trim();
    const name = String(v.vn_name || '').toUpperCase().trim();
    setForm(prev => ({ ...prev, vendorCode: code, partyName: name }));
    setErrors(prev => ({ ...prev, vendorCode: undefined, partyName: undefined }));
    partyFromVendor.current = true; // this name came from the vendor pick
    hideVendorList();
  };

  // ----- Section-name type-ahead -------------------------------------------
  // Suggestions are scoped to the regions the logged-in guard belongs to
  // (resolved server-side from their emp no). Same debounce + stale-guard
  // approach as the vendor list.
  const searchSections = async term => {
    const reqId = ++sectionReqId.current;
    try {
      const resp = await apiPost(ENDPOINTS.sectionList, { q: term, userid: loginUserId });
      if (reqId !== sectionReqId.current) return;
      const rows = resp && Array.isArray(resp.data)
        ? resp.data
        : Array.isArray(resp)
        ? resp
        : [];
      setSectionList(rows);
    } catch (e) {
      if (reqId === sectionReqId.current) setSectionList([]);
    } finally {
      if (reqId === sectionReqId.current) setSectionLoading(false);
    }
  };

  const onSectionChange = text => {
    setField('sectionName', text); // setField upper-cases it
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

  // Pick a section -> store the plain section name (act_value); the dropdown
  // shows "name (plant)" but only the name is kept.
  const pickSection = s => {
    const val = String(s.act_value || s.display_name || '').toUpperCase().trim();
    setForm(prev => ({ ...prev, sectionName: val }));
    setErrors(prev => ({ ...prev, sectionName: undefined }));
    hideSectionList();
  };

  // ----- Scan payload (a): vendor / loading-slip tag -----------------------
  // Format: LS;<ignored>;<ignored>;<vendorCode>;<partyName>;<sectionName>
  const applyLoadingSlip = parts => {
    // parts[0] === 'LS' already checked by the caller. Need indices 3,4,5.
    if (parts.length < 6) {
      Alert.alert('Invalid tag', 'This loading-slip tag is incomplete. Please scan it again.');
      return;
    }
    const vendorCode = (parts[3] || '').trim();
    const partyName = (parts[4] || '').trim();
    const sectionName = (parts[5] || '').trim();
    if (!vendorCode && !partyName && !sectionName) {
      Alert.alert('Invalid tag', 'This loading-slip tag has no vendor details. Please scan it again.');
      return;
    }

    resetAll();
    setForm({ ...EMPTY_FORM, vendorCode, partyName, sectionName });
    setLocked({ vendorCode: true, partyName: true, sectionName: true });
    setNote('Vendor details filled from the tag — enter the vehicle number.');
    // Let the form render, then focus the plate field for the guard.
    setTimeout(() => vehicleRef.current && vehicleRef.current.focus(), 250);
  };

  // ----- Scan payload (b): a vehicle id -> look it up ----------------------
  const resolveVehicle = async vehicleId => {
    setIsResolving(true);
    try {
      const rows = await apiPost(ENDPOINTS.vehicleData, { vehicle_id: vehicleId });
      const record = Array.isArray(rows) && rows.length ? rows[0] : null;

      if (record) {
        // Known vehicle -> fill everything and lock (guard just submits).
        resetAll();
        setForm({
          vehicleNo: (record.vc_vehicle_no || '').toString().trim(),
          partyName: (record.vc_party_name || '').toString().trim(),
          vendorCode: (record.vc_vendor_code || '').toString().trim(),
          driverName: (record.vc_driver_name || '').toString().trim(),
          sectionName: (record.vc_section_name || '').toString().trim(),
          remarks: '',
        });
        setLocked({
          vehicleNo: true,
          partyName: true,
          vendorCode: true,
          driverName: true,
          sectionName: true,
        });
        setNote('');
      } else {
        // Unknown vehicle -> NOT an error. Blank, fully editable form.
        resetAll();
        setNote('New vehicle — it will be saved for next time on submit.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsResolving(false);
    }
  };

  // Look up by plate when the guard finishes typing Vehicle No (on blur).
  // Unlike the scan path, a miss does NOT clear the form — it just flags the
  // vehicle as new, keeping whatever the guard has already typed. A hit fills
  // and locks, same as scanning a known vehicle.
  // plateArg lets the OCR capture pass the value directly (state isn't updated
  // synchronously); onBlur passes a focus event, which is ignored.
  const lookupVehicleByPlate = async plateArg => {
    if (locked.vehicleNo || isResolving) return; // already resolved, or busy
    const source = typeof plateArg === 'string' ? plateArg : form.vehicleNo;
    if (!isValidPlate(source)) {
      // Something was entered but it's not a valid plate -> highlight it now
      // (inline error) instead of waiting for Submit. Empty field clears any error.
      setErrors(prev => ({
        ...prev,
        vehicleNo: String(source || '').trim() ? PLATE_ERROR : undefined,
      }));
      return;
    }
    // Valid -> clear any prior plate error.
    setErrors(prev => (prev.vehicleNo ? { ...prev, vehicleNo: undefined } : prev));
    const plate = normalizePlate(source);
    // Reflect the canonical spaced form in the field (e.g. "GJ07AB1234" -> "GJ 07 AB 1234").
    if (form.vehicleNo !== plate) {
      setForm(prev => ({ ...prev, vehicleNo: plate }));
    }
    setIsResolving(true);
    try {
      const rows = await apiPost(ENDPOINTS.vehicleData, { vehicle_id: plate });
      const record = Array.isArray(rows) && rows.length ? rows[0] : null;
      if (record) {
        hideVendorList();
        hideSectionList();
        partyFromVendor.current = false;
        setForm(prev => ({
          vehicleNo: (record.vc_vehicle_no || '').toString().trim().toUpperCase() || plate,
          partyName: (record.vc_party_name || '').toString().trim().toUpperCase(),
          vendorCode: (record.vc_vendor_code || '').toString().trim().toUpperCase(),
          driverName: (record.vc_driver_name || '').toString().trim().toUpperCase(),
          sectionName: (record.vc_section_name || '').toString().trim().toUpperCase(),
          remarks: prev.remarks, // keep anything already typed in remarks
        }));
        setLocked({
          vehicleNo: true,
          partyName: true,
          vendorCode: true,
          driverName: true,
          sectionName: true,
        });
        setErrors({});
        setNote('');
      } else {
        // First visit — keep what's typed; it will be saved on submit.
        setNote('New vehicle — it will be saved for next time on submit.');
      }
    } catch (e) {
      // Non-blocking: the guard can still fill in and submit manually.
    } finally {
      setIsResolving(false);
    }
  };

  // ----- Number-plate OCR -------------------------------------------------
  const openPlateOcr = async () => {
    if (locked.vehicleNo) return; // fields already resolved/locked
    if (!hasCamPermission) {
      try {
        const status = await Camera.requestCameraPermission();
        setHasCamPermission(status === 'granted' || status === 'authorized');
      } catch (e) {}
    }
    setCamMode('plate');
    setOcrOpen(true);
  };

  // Capture the plate, OCR it on-device, fill Vehicle No, then look it up.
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
        const spaced = normalizePlate(val);
        setForm(prev => ({ ...prev, vehicleNo: spaced }));
        setErrors(prev => ({ ...prev, vehicleNo: undefined }));
        setNote('');
        // Auto-fill from the master if this plate is already known.
        await lookupVehicleByPlate(spaced);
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

  // ----- "Add more details": Order No + Material Description ----------------
  // Both optional. Values are upper-cased to match the rest of the screen;
  // Material Description is sanitized (newlines + blocked chars stripped) and
  // capped, exactly like Remarks.
  const setDetail = (key, value) => {
    const up = String(value || '').toUpperCase();
    const v = key === 'materialDesc' ? sanitizeRemarks(up, DESC_MAX) : up.slice(0, ORDER_MAX);
    setForm(prev => ({ ...prev, [key]: v }));
  };

  // Document OCR -> tap a line chip to fill the selected field. Order No is
  // replaced; Material Description appends (space-joined) so several lines can
  // be collected. Nothing happens until a field is selected (tapped/focused).
  const assignChip = text => {
    if (!activeDetail) {
      Alert.alert('Select a field', 'Tap Order No or Material Description first, then tap a scanned line to fill it.');
      return;
    }
    const clean = String(text || '').trim().toUpperCase();
    if (activeDetail === 'orderNo') {
      setForm(prev => ({ ...prev, orderNo: clean.slice(0, ORDER_MAX) }));
    } else {
      setForm(prev => {
        const base = prev.materialDesc ? prev.materialDesc + ' ' : '';
        return { ...prev, materialDesc: sanitizeRemarks(base + clean, DESC_MAX) };
      });
    }
  };

  // Clear ONLY the scanned chips; keep whatever is typed in the two fields.
  const clearDocScan = () => {
    setDocChips([]);
    setActiveDetail(null);
  };

  const openDocOcr = async () => {
    if (!hasCamPermission) {
      try {
        const status = await Camera.requestCameraPermission();
        setHasCamPermission(status === 'granted' || status === 'authorized');
      } catch (e) {}
    }
    setCamMode('doc');
    setOcrOpen(true);
  };

  // Capture the document, OCR it on-device, and show the text lines as chips.
  const captureDetailDoc = async () => {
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
      const lines = linesFromOcr(result);
      if (!lines.length) {
        Alert.alert('No text read', 'Could not read any text from the image. Please try again or type the details.');
      } else {
        setDocChips(lines);
      }
    } catch (e) {
      Alert.alert('Scan', 'Could not read the document. Please try again or type the details.');
    } finally {
      try { await RNFS.unlink(originalPath); } catch (e2) {}
      setOcrBusy(false);
    }
  };

  const onQrScanned = async scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    if (!raw) {
      Alert.alert(MSG.QR_UNREADABLE.title, MSG.QR_UNREADABLE.message);
      return;
    }
    // A loading-slip tag is a ";"-delimited string whose FIRST token is "LS".
    const parts = raw.split(';');
    if ((parts[0] || '').trim().toUpperCase() === 'LS') {
      applyLoadingSlip(parts);
      return;
    }
    // Otherwise treat the whole value as a vehicle id and look it up.
    await resolveVehicle(raw);
  };

  // ----- Validation --------------------------------------------------------
  const validate = () => {
    const next = {};
    FIELDS.forEach(f => {
      if (f.required && !String(form[f.key] || '').trim()) {
        next[f.key] = `${f.label.replace(/\.$/, '')} is required`;
      }
    });
    // Plate shape (DIL rule) — only when something was entered; the required
    // check above already covers the empty case.
    if (String(form.vehicleNo || '').trim() && !isValidPlate(form.vehicleNo)) {
      next.vehicleNo = PLATE_ERROR;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  // ----- Submit ------------------------------------------------------------
  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!validate()) {
      return; // inline errors are shown; no toast
    }
    await doSubmit(false);
  };

  // Posts the inward. `force` is set true only on the SECOND pass, after the
  // operator confirms force-closing previous open gate-in(s) for this vehicle.
  const doSubmit = async force => {
    // Normalize every string before sending; the plate gets the canonical form.
    const payload = {
      vehicleno: normalizePlate(form.vehicleNo),
      partyname: form.partyName.trim(),
      vendorcode: form.vendorCode.trim(),
      drivername: form.driverName.trim(),
      sectionname: form.sectionName.trim(),
      remarks: sanitizeRemarks(form.remarks.trim(), 30),
      // Optional "more details". Sent empty when the box is unchecked, so the
      // server behaves exactly as before. On the server: FVARCHAR0005 takes the
      // order_no when it is non-empty, otherwise the vendorcode; FVARCHAR0008
      // takes the material_description.
      order_no: moreDetails ? form.orderNo.trim().slice(0, ORDER_MAX) : '',
      material_description: moreDetails ? sanitizeRemarks(form.materialDesc.trim(), DESC_MAX) : '',
      userid: loginUserId,
      sectionid: sectionId,
      imei: deviceId, // deviceId -> vc_create_ip on the server
      ...(force ? { force_close: '1' } : {}),
    };

    setIsSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.vehicleInward, payload);
      const status = resp && String(resp.status).toLowerCase();

      if (status === 'ok') {
        Alert.alert('Success', (resp && resp.message) || 'Vehicle Inward Completed', [
          { text: 'OK', onPress: resetAll },
        ]);
      } else if (status === 'confirm') {
        // This vehicle already has open gate-in(s) for this plant (previous
        // gate-out was missed). Ask before force-closing them.
        const count = resp && Number(resp.count) > 0 ? Number(resp.count) : 1;
        Alert.alert(
          'Previous entry still open',
          (resp && resp.message) ||
            'This vehicle already has an open gate-in for this plant. Continuing will force-close it and create a fresh gate-in.',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: count > 1 ? `Close all ${count} & Gate In` : 'Close & Gate In',
              onPress: () => doSubmit(true),
            },
          ],
        );
      } else {
        // Server reported a business failure — retryable, never silently dropped.
        Alert.alert('Could not save', (resp && resp.message) || 'Please try again.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderField = f => {
    const isLocked = !!locked[f.key];
    const err = errors[f.key];
    const inputEl = (
      <TextInput
        style={[
          styles.input,
          f.multiline && styles.inputMultiline,
          isLocked && styles.inputLocked,
          err && styles.inputError,
          f.key === 'vehicleNo' && styles.inputFlex,
        ]}
        ref={f.key === 'vehicleNo' ? vehicleRef : undefined}
        value={form[f.key]}
        onChangeText={t =>
          f.key === 'vendorCode'
            ? onVendorChange(t)
            : f.key === 'sectionName'
            ? onSectionChange(t)
            : f.key === 'remarks'
            ? setField('remarks', sanitizeRemarks(t, f.maxLen))
            : setField(f.key, t)
        }
        editable={!isLocked}
        onBlur={f.key === 'vehicleNo' ? lookupVehicleByPlate : undefined}
        placeholder={f.placeholder}
        placeholderTextColor="#9AA0AA"
        autoCapitalize="characters"
        autoCorrect={false}
        multiline={!!f.multiline}
        maxLength={f.maxLen}
        returnKeyType={f.multiline ? 'default' : 'next'}
        accessibilityLabel={f.label}
      />
    );
    return (
      <View key={f.key} style={f.key === 'vehicleNo' ? undefined : styles.fieldGap}>
        <Text style={styles.label}>
          {f.label} {f.required ? <Text style={styles.req}>*</Text> : null}
        </Text>

        {/* Vehicle No. carries an inline "Scan Plate" (OCR) camera button. */}
        {f.key === 'vehicleNo' ? (
          <View style={styles.vehicleRow}>
            {inputEl}
            <TouchableOpacity
              style={[styles.inlineOcrBtn, isLocked && styles.inlineOcrBtnDisabled]}
              onPress={openPlateOcr}
              disabled={isLocked}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Scan vehicle number plate with camera"
            >
              <Image source={CAMERA_ICON} style={styles.inlineOcrIcon} />
              <Text style={styles.inlineOcrText}>Scan</Text>
            </TouchableOpacity>
          </View>
        ) : (
          inputEl
        )}

        {/* Vendor-code suggestions, shown just below the field while typing. */}
        {f.key === 'vendorCode' && !isLocked && showVendor ? (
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
                  accessibilityRole="button"
                  accessibilityLabel={`Vendor ${v.vn_code} ${v.vn_name}`}
                >
                  <Text style={styles.suggestCode}>{v.vn_code}</Text>
                  <Text style={styles.suggestName} numberOfLines={1}>
                    {v.vn_name}
                  </Text>
                </TouchableOpacity>
              ))
            ) : (
              <Text style={styles.suggestEmpty}>No matching vendor</Text>
            )}
          </View>
        ) : null}

        {/* Section-name suggestions, shown just below the field while typing. */}
        {f.key === 'sectionName' && !isLocked && showSection ? (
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
                  accessibilityRole="button"
                  accessibilityLabel={`Section ${s.display_name || s.act_value}`}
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

        {f.maxLen ? (
          <Text
            style={[
              styles.counter,
              String(form[f.key] || '').length >= f.maxLen && styles.counterDanger,
              String(form[f.key] || '').length >= f.maxLen * 0.9 &&
                String(form[f.key] || '').length < f.maxLen &&
                styles.counterWarn,
            ]}
          >
            {String(form[f.key] || '').length} / {f.maxLen}
          </Text>
        ) : null}

        {err ? <Text style={styles.errorText}>{err}</Text> : null}
      </View>
    );
  };

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        // iOS: inset the scroll view by the keyboard so the focused field stays
        // visible. Android uses windowSoftInputMode=adjustResize (manifest),
        // which resizes the window and lets the ScrollView scroll the focused
        // field into view automatically.
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
      >
        {/* ---------- Scan ---------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Vehicle Inward</Text>
          <Text style={styles.cardSub}>
            Scan a vehicle or loading-slip tag to auto-fill, or enter details manually.
          </Text>
          <TouchableOpacity
            style={[styles.scanBtn, isResolving && { opacity: 0.6 }]}
            onPress={() => setIsScannerOpen(true)}
            disabled={isResolving}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Scan vehicle or loading-slip tag"
          >
            {isResolving ? (
              <View style={styles.scanBusyRow}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <Text style={styles.scanBtnText}>Checking…</Text>
              </View>
            ) : (
              <>
                <Image source={QR_ICON} style={styles.qrImg} />
                <Text style={styles.scanBtnText}>Scan</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* ---------- Form ---------- */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>Entry Details</Text>
            <TouchableOpacity
              onPress={resetAll}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Clear the form"
            >
              <Text style={styles.clearLink}>Clear</Text>
            </TouchableOpacity>
          </View>

          {/* Vehicle No. first, with its contextual note just beneath. */}
          {renderField(FIELDS[0])}
          {note ? <Text style={styles.note}>{note}</Text> : null}

          {FIELDS.slice(1).map(renderField)}

          {/* ---------- Add more details (optional) ---------- */}
          <TouchableOpacity
            style={styles.moreRow}
            onPress={() => setMoreDetails(p => !p)}
            activeOpacity={0.7}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: moreDetails }}
            accessibilityLabel="Add more details"
          >
            <View style={[styles.checkbox, moreDetails && styles.checkboxOn]}>
              {moreDetails ? <Text style={styles.checkboxTick}>✓</Text> : null}
            </View>
            <Text style={styles.moreLabel}>Add more details</Text>
          </TouchableOpacity>

          {moreDetails ? (
            <View style={styles.moreBox}>
              {/* Scan Document -> OCR -> tap a line chip into the selected field */}
              <TouchableOpacity
                style={styles.docScanBtn}
                onPress={openDocOcr}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Scan document to read Order No and Material Description"
              >
                <Image source={CAMERA_ICON} style={styles.docScanIcon} />
                <Text style={styles.docScanText}>Scan Document</Text>
              </TouchableOpacity>

              {docChips.length ? (
                <View style={styles.chipsCard}>
                  <View style={styles.chipsHeader}>
                    <Text style={styles.chipsTitle}>Scanned Text — tap a field, then a line</Text>
                    <TouchableOpacity style={styles.chipsClear} onPress={clearDocScan} activeOpacity={0.8}>
                      <Text style={styles.chipsClearText}>Clear</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.chipsWrap}>
                    {docChips.map((c, i) => (
                      <TouchableOpacity
                        key={`${c}-${i}`}
                        style={styles.chip}
                        onPress={() => assignChip(c)}
                        activeOpacity={0.7}
                        accessibilityRole="button"
                        accessibilityLabel={`Scanned line ${c}`}
                      >
                        <Text style={styles.chipText} numberOfLines={1}>{c}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              ) : null}

              {/* Order No */}
              <Text style={[styles.label, { marginTop: 12 }]}>Order No</Text>
              <TextInput
                style={[styles.input, activeDetail === 'orderNo' && styles.inputActive]}
                value={form.orderNo}
                onFocus={() => setActiveDetail('orderNo')}
                onChangeText={t => setDetail('orderNo', t)}
                placeholder="Order number"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={ORDER_MAX}
                accessibilityLabel="Order No"
              />

              {/* Material Description */}
              <Text style={[styles.label, { marginTop: 12 }]}>Material Description</Text>
              <TextInput
                style={[styles.input, styles.inputMultiline, activeDetail === 'materialDesc' && styles.inputActive]}
                value={form.materialDesc}
                onFocus={() => setActiveDetail('materialDesc')}
                onChangeText={t => setDetail('materialDesc', t)}
                placeholder="Material description"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
                multiline
                maxLength={DESC_MAX}
                accessibilityLabel="Material Description"
              />
              <Text
                style={[
                  styles.counter,
                  form.materialDesc.length >= DESC_MAX && styles.counterDanger,
                  form.materialDesc.length >= DESC_MAX * 0.9 &&
                    form.materialDesc.length < DESC_MAX &&
                    styles.counterWarn,
                ]}
              >
                {form.materialDesc.length} / {DESC_MAX}
              </Text>

              <Text style={styles.moreHint}>
                Scan the document and tap a line to fill a field, or type directly. Both are optional.
              </Text>
            </View>
          ) : null}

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
      </ScrollView>

      {isScannerOpen && (
        <ScannerBoundary
          onClose={() => setIsScannerOpen(false)}
          message="The scanner couldn't start on this device. Please try again or contact IT support."
        >
          <QrScanner
            visible
            hint="Align the vehicle or loading-slip tag within the frame"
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

      {/* On-device OCR progress */}
      {ocrBusy ? (
        <BrandLoader
          title="Vehicle In"
          caption={camMode === 'doc' ? 'Reading document…' : 'Reading vehicle number…'}
        />
      ) : null}

      {/* Camera — standard scanner design: full-screen Modal (covers the app
          header), black bg, red corner frame, pill buttons — matches the
          Returnable Material Inward scanner / QrScanner. Reused for the plate
          OCR ('plate') and the Scan Document OCR ('doc'). */}
      {ocrOpen ? (
        <Modal visible animationType="slide" onRequestClose={() => setOcrOpen(false)}>
          {!camDevice || !hasCamPermission ? (
            <View style={styles.camPermWrap}>
              <Text style={styles.camPermMsg}>
                {!camDevice ? 'No camera available on this device.' : 'Camera permission is required.'}
              </Text>
              {!hasCamPermission ? (
                <TouchableOpacity
                  style={styles.camPermBtn}
                  activeOpacity={0.85}
                  onPress={async () => {
                    try {
                      const status = await Camera.requestCameraPermission();
                      setHasCamPermission(status === 'granted' || status === 'authorized');
                    } catch (e) {}
                  }}
                >
                  <Text style={styles.camPermBtnText}>Grant Permission</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity style={styles.camPermCancel} onPress={() => setOcrOpen(false)}>
                <Text style={styles.camPermCancelText}>Close</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.camRoot}>
              <Camera ref={camRef} style={StyleSheet.absoluteFill} device={camDevice} isActive photo />
              <View style={[styles.camUi, { paddingTop: topInset + 20 }]} pointerEvents="box-none">
                <View style={styles.camTop}>
                  <Text style={styles.camHintTxt}>
                    {camMode === 'doc'
                      ? 'Fill the frame with the challan / order document'
                      : 'Fill the frame with the number plate'}
                  </Text>
                  {canFlip ? (
                    <TouchableOpacity
                      style={styles.flipPill}
                      onPress={() => setIsFrontCamera(p => !p)}
                      activeOpacity={0.85}
                      accessibilityLabel={isFrontCamera ? 'Switch to back camera' : 'Switch to front camera'}
                    >
                      <View style={{ marginRight: 7 }}>
                        <FlipCameraIcon size={16} color="#FFFFFF" />
                      </View>
                      <Text style={styles.flipPillText}>{isFrontCamera ? 'Back Camera' : 'Front Camera'}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>

                <View style={[styles.docFrame, { width: camFrameW, height: camFrameH }]}>
                  <View style={[styles.cnr, styles.cnrTL, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrTR, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrBL, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrBR, { width: camCorner, height: camCorner }]} />
                </View>

                <View style={styles.camBottom}>
                  <TouchableOpacity style={styles.cancelPill} onPress={() => setOcrOpen(false)} activeOpacity={0.85}>
                    <Text style={styles.cancelPillText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.shutterRing}
                    onPress={camMode === 'doc' ? captureDetailDoc : capturePlate}
                    activeOpacity={0.8}
                    accessibilityLabel="Capture"
                  >
                    <View style={styles.shutterCore} />
                  </TouchableOpacity>
                  <View style={styles.camBottomSpacer} />
                </View>
              </View>
            </View>
          )}
        </Modal>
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
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clearLink: {
    color: COLORS.primaryRed,
    fontWeight: '700',
    fontSize: 13,
    marginBottom: 6,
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
  inputMultiline: { minHeight: 48, textAlignVertical: 'top' },
  inputLocked: { backgroundColor: '#F3F4F6', color: COLORS.mediumText },
  inputError: { borderColor: COLORS.primaryRed },
  inputActive: { borderColor: COLORS.primaryRed, borderWidth: 1.5 },

  // "Add more details" checkbox + optional Order No / Material Description
  moreRow: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  checkbox: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.55)', backgroundColor: '#fff',
    alignItems: 'center', justifyContent: 'center', marginRight: 10,
  },
  checkboxOn: { backgroundColor: COLORS.primaryRed, borderColor: COLORS.primaryRed },
  checkboxTick: { color: '#fff', fontSize: 14, fontWeight: '900', lineHeight: 16 },
  moreLabel: { color: COLORS.darkText, fontSize: 15, fontWeight: '600' },
  moreBox: {
    marginTop: 12, borderWidth: 1, borderColor: 'rgba(227,0,27,0.25)',
    borderRadius: 12, padding: 12, backgroundColor: 'rgba(255,240,240,0.35)',
  },
  moreHint: { color: COLORS.mediumText, fontSize: 12, marginTop: 10, fontStyle: 'italic' },
  docScanBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    backgroundColor: COLORS.primaryRed, borderRadius: 12, height: 46,
  },
  docScanIcon: { width: 20, height: 20, tintColor: '#FFFFFF', marginRight: 8 },
  docScanText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  chipsCard: {
    marginTop: 12, borderWidth: 1, borderColor: 'rgba(227,0,27,0.30)',
    borderRadius: 12, padding: 10, backgroundColor: '#fff',
  },
  chipsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  chipsTitle: { color: COLORS.muted || '#6c757d', fontSize: 12, fontWeight: '700', textTransform: 'uppercase', flex: 1 },
  chipsClear: { borderWidth: 1, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: '#fff' },
  chipsClearText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 12 },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: {
    backgroundColor: '#fff', borderWidth: 1, borderColor: COLORS.inputBorder || 'rgba(0,0,0,0.15)',
    borderRadius: 16, paddingHorizontal: 11, paddingVertical: 7, marginRight: 7, marginBottom: 7, maxWidth: '100%',
  },
  chipText: { color: COLORS.darkText, fontSize: 13 },

  // Full-screen scanner (Modal) — matches Returnable Material Inward / QrScanner
  camRoot: { flex: 1, backgroundColor: '#000' },
  camUi: { flex: 1, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingBottom: 44 },
  camTop: { alignItems: 'center' },
  camHintTxt: { color: '#FFFFFF', fontWeight: '600', fontSize: 16, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  flipPill: { flexDirection: 'row', alignItems: 'center', marginTop: 14, backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)', borderRadius: 50, paddingHorizontal: 18, paddingVertical: 9 },
  flipPillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  docFrame: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderRadius: 16 },
  cnr: { position: 'absolute', borderColor: COLORS.primaryRed },
  cnrTL: { top: -2, left: -2, borderTopWidth: 5, borderLeftWidth: 5, borderTopLeftRadius: 16 },
  cnrTR: { top: -2, right: -2, borderTopWidth: 5, borderRightWidth: 5, borderTopRightRadius: 16 },
  cnrBL: { bottom: -2, left: -2, borderBottomWidth: 5, borderLeftWidth: 5, borderBottomLeftRadius: 16 },
  cnrBR: { bottom: -2, right: -2, borderBottomWidth: 5, borderRightWidth: 5, borderBottomRightRadius: 16 },
  camBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' },
  cancelPill: { width: 96, alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)', borderRadius: 50, paddingVertical: 12 },
  cancelPillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  shutterRing: { width: 74, height: 74, borderRadius: 50, borderWidth: 4, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.22)' },
  shutterCore: { width: 56, height: 56, borderRadius: 50, backgroundColor: '#FFFFFF' },
  camBottomSpacer: { width: 96 },
  camPermWrap: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', padding: 32 },
  camPermMsg: { color: '#FFFFFF', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  camPermBtn: { marginTop: 22, backgroundColor: COLORS.primaryRed, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 50 },
  camPermBtnText: { color: '#FFFFFF', fontWeight: '700' },
  camPermCancel: { marginTop: 18 },
  camPermCancelText: { color: 'rgba(255,255,255,0.8)', fontSize: 14, fontWeight: '600' },
  errorText: { color: COLORS.primaryRed, fontSize: 12.5, marginTop: 6, fontWeight: '600' },
  note: { color: COLORS.mediumText, fontSize: 12.5, marginTop: 8, fontStyle: 'italic' },
  counter: { color: '#6c757d', fontSize: 12, marginTop: 3, alignSelf: 'flex-end' },
  counterWarn: { color: '#d97706', fontWeight: 'bold' },
  counterDanger: { color: 'red', fontWeight: 'bold' },

  // Vendor-code suggestion dropdown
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

  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 12,
    height: 44,
  },
  scanBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15, marginLeft: 8 },
  // Vehicle No. field with an inline "Scan" (OCR) camera button.
  vehicleRow: { flexDirection: 'row', alignItems: 'stretch' },
  inputFlex: { flex: 1 },
  inlineOcrBtn: {
    marginLeft: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primaryRed,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
  },
  inlineOcrBtnDisabled: { backgroundColor: '#C9CDD3' },
  inlineOcrIcon: { width: 20, height: 20, tintColor: '#FFFFFF' },
  inlineOcrText: { color: '#FFFFFF', fontWeight: '700', fontSize: 11, marginTop: 2 },

  // Number-plate OCR camera overlay
  camOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#000',
    zIndex: 1000,
    elevation: 1000,
  },
  camFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  camFallbackText: { color: '#FFFFFF', fontSize: 15, textAlign: 'center', marginBottom: 20 },
  camClose: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 12,
    paddingHorizontal: 30,
  },
  camCloseText: { color: '#FFFFFF', fontWeight: '700' },
  camHint: { position: 'absolute', top: 60, left: 0, right: 0, alignItems: 'center' },
  camHintText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
  },
  camBar: {
    position: 'absolute',
    bottom: 36,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 24,
  },
  camSideBtn: { padding: 12 },
  camSideText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  shutter: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.primaryRed,
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 50,
  },
  shutterIcon: { width: 20, height: 20, tintColor: '#FFFFFF' },
  shutterText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15, marginLeft: 9 },
  scanBusyRow: { flexDirection: 'row', alignItems: 'center' },
  qrImg: { width: 19, height: 19, tintColor: '#FFFFFF' },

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
});

export default VehicleInScreen;
