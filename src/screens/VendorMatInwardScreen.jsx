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
  Modal,
  Alert,
} from 'react-native';
import { Camera, useCameraDevice } from 'react-native-vision-camera';
import TextRecognition from '@react-native-ml-kit/text-recognition';
import RNFS from 'react-native-fs';
import ImageResizer from '@bam.tech/react-native-image-resizer';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import { COLORS } from '../theme';
import { ENDPOINTS, BASE_URL } from '../config';
import { MSG } from '../constants/messages';
import BrandLoader from '../components/BrandLoader';
import useSafeTopInset from '../hooks/useSafeTopInset';
import useResponsive from '../hooks/useResponsive';

const CAMERA_ICON = require('../assets/camera.png');

// Flip-camera icon — same vector the standard QR scanner uses.
const FlipCameraIcon = ({ size = 16, color = '#FFFFFF' }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <Path d="M23 4v6h-6M1 20v-6h6" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    <Path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);

// Header fields (what OCR chips get tap-assigned into). order = display order.
const FIELDS = [
  { key: 'vehicleNo',    label: 'Vehicle Number',   type: 'vehicle', autoCap: 'characters', keyboard: 'default' },
  { key: 'challanNo',    label: 'Challan No',        type: 'text',    autoCap: 'characters', keyboard: 'default' },
  { key: 'supplierName', label: 'Supplier Name',     type: 'text',    autoCap: 'words',      keyboard: 'default' },
  { key: 'mobileNo',     label: "Driver's Mobile No", type: 'mobile', autoCap: 'none',       keyboard: 'number-pad' },
];
const EMPTY_FORM = { vehicleNo: '', challanNo: '', supplierName: '', mobileNo: '' };
const MOBILE_RE = /^[6-9]\d{9}$/;

// Clean a scanned chip for the field it's dropped into (done on assign, so the
// chip list stays raw). Mobile -> last 10 digits; Vehicle -> compact uppercase.
const normalizeFor = (type, text) => {
  const s = String(text == null ? '' : text);
  if (type === 'mobile') {
    let d = s.replace(/\D/g, '');
    if (d.length > 10) d = d.replace(/^91/, '').replace(/^0/, '');
    return d.slice(-10);
  }
  if (type === 'vehicle') return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.trim();
};

// Turn an ML Kit result into a de-duplicated list of text lines (the chips).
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

// Returnable Material Inward — native.
//   • Scan Document  -> on-device OCR -> tap-assign chips into the header fields.
//   • Attach Challan -> capture/keep a challan photo + description, add it as a
//     line (stored immediately via rtype add; inward number minted on first add).
//   • Submit -> finalise the header (vehicle / challan no / supplier / mobile).
// The scanned document is auto-staged into Attach Challan, so one capture both
// fills the fields (via chips) and becomes the challan photo.
const VendorMatInwardScreen = () => {
  const [form, setForm] = useState(EMPTY_FORM);
  const [inwardNo, setInwardNo] = useState('XXXX');
  const [lines, setLines] = useState([]);          // [{ id, desc }]

  // OCR header-assist
  const [chips, setChips] = useState([]);
  const [usedChips, setUsedChips] = useState({});
  const [scanned, setScanned] = useState(false);
  const [activeField, setActiveField] = useState('');

  // Attach-challan
  const [challanPhoto, setChallanPhoto] = useState(''); // staged photo path (no scheme)
  const [desc, setDesc] = useState('');

  // Camera
  const [camMode, setCamMode] = useState('ocr');        // 'ocr' | 'challan'
  const [ocrOpen, setOcrOpen] = useState(false);
  const [hasCamPermission, setHasCamPermission] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [loginUserId, setLoginUserId] = useState('');

  // Photo viewer
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerUri, setViewerUri] = useState('');

  // inward number + sequential upload queue (so the number is minted once)
  const inwardNoRef = useRef('XXXX');
  const uploadChainRef = useRef(Promise.resolve());

  const camRef = useRef(null);
  const [camPosition, setCamPosition] = useState('back');
  const backDevice = useCameraDevice('back');
  const frontDevice = useCameraDevice('front');
  const camDevice = camPosition === 'front' ? frontDevice : backDevice;
  const canFlip = !!backDevice && !!frontDevice;
  const flipCamera = () => setCamPosition(p => (p === 'front' ? 'back' : 'front'));

  const topInset = useSafeTopInset();
  const { shortEdge, scale } = useResponsive();
  const camFrameW = Math.round(Math.min(scale(300), shortEdge * 0.86));
  const camFrameH = Math.round(camFrameW * 1.2);
  const camCorner = Math.round(camFrameW * 0.12);

  useEffect(() => {
    let alive = true;
    (async () => {
      const uid = await getItem(KEYS.userId);
      if (alive) setLoginUserId((uid || '').toString().trim());
    })();
    return () => { alive = false; };
  }, []);

  const unlinkQuietly = async path => { if (path) { try { await RNFS.unlink(path); } catch (e) {} } };

  // ----- Camera open -------------------------------------------------------
  const openCamera = async mode => {
    setCamMode(mode);
    if (!hasCamPermission) {
      try {
        const status = await Camera.requestCameraPermission();
        setHasCamPermission(status === 'granted' || status === 'authorized');
      } catch (e) {}
    }
    setOcrOpen(true);
  };

  const onCapture = async () => {
    if (!camRef.current) return;
    let path = '';
    try {
      const photo = await camRef.current.takePhoto({ qualityPrioritization: 'quality' });
      path = photo.path.replace('file://', '');
    } catch (e) {
      Alert.alert('Camera', 'Could not capture the photo. Please try again.');
      return;
    }
    setOcrOpen(false);

    if (camMode === 'challan') {
      // Just stage the photo as the challan to attach.
      await unlinkQuietly(challanPhoto);
      setChallanPhoto(path);
      return;
    }

    // OCR mode: read text -> chips, and stage the same photo as the challan.
    setOcrBusy(true);
    try {
      const result = await TextRecognition.recognize('file://' + path);
      const found = linesFromOcr(result);
      await unlinkQuietly(challanPhoto);
      setChallanPhoto(path);
      setChips(found);
      setUsedChips({});
      setScanned(true);
      if (found.length === 0) {
        Alert.alert('No text found', 'No text could be read. You can type the details, and the photo is ready to attach below.');
      }
    } catch (e) {
      await unlinkQuietly(challanPhoto);
      setChallanPhoto(path);
      setChips([]);
      setUsedChips({});
      setScanned(true);
      Alert.alert('Scan', 'Could not read text. You can type the details, and the photo is ready to attach below.');
    } finally {
      setOcrBusy(false);
    }
  };

  // Tap a chip -> fill the active field (normalised).
  const assignChip = (index, text) => {
    if (!activeField) {
      Alert.alert('Select a field', 'Tap a field first, then tap a scanned chip to fill it.');
      return;
    }
    const fld = FIELDS.find(f => f.key === activeField);
    setForm(prev => ({ ...prev, [activeField]: normalizeFor(fld ? fld.type : 'text', text) }));
    setUsedChips(prev => ({ ...prev, [index]: true }));
  };

  // Clear ONLY the scanned text; keep filled fields, staged photo and lines.
  const clearScan = () => {
    setChips([]);
    setUsedChips({});
    setScanned(false);
  };

  const retakeChallan = async () => { await unlinkQuietly(challanPhoto); setChallanPhoto(''); };

  // Open a stored challan photo (served by the token-guarded API rtype=view).
  const openStoredPhoto = async file => {
    if (!file) return;
    const [token, device] = await Promise.all([getItem(KEYS.apiToken), getDeviceId()]);
    const uri =
      `${BASE_URL}/${ENDPOINTS.vendorMatInward}?rtype=view` +
      `&file=${encodeURIComponent(file)}` +
      `&token=${encodeURIComponent(token || '')}` +
      `&device_id=${encodeURIComponent(device || '')}` +
      `&employee_id=${encodeURIComponent(loginUserId || '')}`;
    setViewerUri(uri);
    setViewerOpen(true);
  };

  // Open the not-yet-uploaded (local) challan photo.
  const openLocalPhoto = () => { if (challanPhoto) { setViewerUri('file://' + challanPhoto); setViewerOpen(true); } };

  // ----- Add a challan line (optimistic + compressed background upload) ----
  // Compress the attachment for upload (full-res local copy is kept for OCR/view).
  const compressForUpload = async path => {
    try {
      const r = await ImageResizer.createResizedImage('file://' + path, 1200, 1200, 'JPEG', 60, 0);
      return { uri: r.uri, path: (r.path || '').replace('file://', '') };
    } catch (e) {
      return { uri: 'file://' + path, path: '' };
    }
  };

  // Upload one line in the background. Queued (see enqueueUpload) so the inward
  // number is minted exactly once even if the guard adds several quickly.
  const uploadLine = async line => {
    const comp = await compressForUpload(line.photoPath);
    try {
      const resp = await apiPost(ENDPOINTS.vendorMatInward, {
        rtype: 'add',
        inward_no: inwardNoRef.current,
        desc: line.desc,
        userid: loginUserId,
        invoice: { uri: comp.uri, type: 'image/jpeg', name: 'challan_' + Date.now() + '.jpg' },
      });
      if (comp.path) await unlinkQuietly(comp.path);
      if (resp && String(resp.status) === 'success') {
        inwardNoRef.current = String(resp.inward_no);
        setInwardNo(String(resp.inward_no));
        setLines(prev => prev.map(l => (l.clientId === line.clientId ? { ...l, status: 'done', id: resp.id, file: resp.file } : l)));
        await unlinkQuietly(line.photoPath); // stored on the server now
      } else {
        setLines(prev => prev.map(l => (l.clientId === line.clientId ? { ...l, status: 'failed' } : l)));
      }
    } catch (e) {
      if (comp.path) await unlinkQuietly(comp.path);
      setLines(prev => prev.map(l => (l.clientId === line.clientId ? { ...l, status: 'failed' } : l)));
    }
  };

  const enqueueUpload = line => {
    uploadChainRef.current = uploadChainRef.current.then(() => uploadLine(line)).catch(() => {});
  };

  // OPTIMISTIC: the row appears instantly and uploads in the background, so the
  // guard can keep scanning / typing / adding without waiting.
  const addChallan = () => {
    if (!loginUserId) return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    if (!challanPhoto) return Alert.alert('No photo', 'Please capture or scan the challan photo first.');
    if (!desc.trim()) return Alert.alert('Description', 'Please enter a description for this challan.');

    const line = { clientId: 'c' + Date.now(), status: 'uploading', desc: desc.trim(), photoPath: challanPhoto };
    setLines(prev => [...prev, line]);
    setChallanPhoto('');   // free the attach card (DON'T unlink — upload needs the file)
    setDesc('');
    enqueueUpload(line);
  };

  const retryLine = line => {
    setLines(prev => prev.map(l => (l.clientId === line.clientId ? { ...l, status: 'uploading' } : l)));
    enqueueUpload({ ...line, status: 'uploading' });
  };

  const openLinePhoto = line => {
    if (line.file) return openStoredPhoto(line.file);
    if (line.photoPath) { setViewerUri('file://' + line.photoPath); setViewerOpen(true); }
  };

  const deleteLine = line => {
    Alert.alert('Delete challan', 'Remove this challan?', [
      { text: 'No', style: 'cancel' },
      {
        text: 'Yes',
        style: 'destructive',
        onPress: async () => {
          if (line.status === 'done' && line.id != null) {
            try {
              const resp = await apiPost(ENDPOINTS.vendorMatInward, { rtype: 'del', inward_no: inwardNoRef.current, inv_id: line.id, userid: loginUserId });
              if (resp && String(resp.status) === 'success') {
                setLines(prev => prev.filter(l => l.clientId !== line.clientId));
              } else {
                Alert.alert('Could not delete', (resp && resp.message) || 'Please try again.');
              }
            } catch (e) {
              if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
            }
          } else {
            await unlinkQuietly(line.photoPath);
            setLines(prev => prev.filter(l => l.clientId !== line.clientId));
          }
        },
      },
    ]);
  };

  const resetAll = useCallback(async () => {
    await unlinkQuietly(challanPhoto);
    for (const l of lines) { if (l.photoPath) await unlinkQuietly(l.photoPath); }
    inwardNoRef.current = 'XXXX';
    setForm(EMPTY_FORM);
    setInwardNo('XXXX');
    setLines([]);
    setChips([]);
    setUsedChips({});
    setScanned(false);
    setChallanPhoto('');
    setDesc('');
    setActiveField('');
  }, [challanPhoto, lines]);

  // ----- Submit (finalise header) -----------------------------------------
  const submit = async () => {
    if (!loginUserId) return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    if (inwardNo === 'XXXX') return Alert.alert('Add a challan', 'Please add at least one challan first.');
    for (const f of FIELDS) {
      if (!String(form[f.key] || '').trim()) return Alert.alert('Required', 'Please fill all required fields.');
    }
    if (!MOBILE_RE.test(form.mobileNo)) return Alert.alert('Mobile number', 'Please enter a valid 10-digit mobile number.');
    const doneCount = lines.filter(l => l.status === 'done').length;
    const pending = lines.some(l => l.status === 'uploading');
    if (doneCount === 0) return Alert.alert('Add a challan', pending ? 'A challan is still uploading — please wait a moment.' : 'Please add at least one challan photo.');

    setSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.vendorMatInward, {
        rtype: 'submit',
        inward_no: inwardNo,
        vehicle_no: form.vehicleNo.trim(),
        invoice_no: form.challanNo.trim(),
        supplier_name: form.supplierName.trim(),
        mobile_no: form.mobileNo.trim(),
        userid: loginUserId,
      });
      const ok = resp && String(resp.status) === 'success';
      Alert.alert(
        ok ? 'Success' : 'Could not submit',
        (resp && resp.message) || (ok ? 'Material details inserted successfully' : 'Please try again.'),
        ok ? [{ text: 'OK', onPress: resetAll }] : undefined,
      );
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setSubmitting(false);
    }
  };

  const onChange = (key, raw) => {
    let v = raw;
    if (key === 'mobileNo') v = raw.replace(/[^0-9]/g, '').slice(0, 10);
    else if (key === 'vehicleNo') v = raw.toUpperCase();
    setForm(prev => ({ ...prev, [key]: v }));
  };

  const busy = ocrBusy || submitting;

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
          {/* Scan document (OCR -> fill header via chips) */}
          <View style={styles.card}>
            {!scanned ? (
              <>
                <Text style={styles.cardTitle}>Scan Document</Text>
                <Text style={styles.cardSub}>Scan the challan to read its text, then tap a field and tap a chip to fill it.</Text>
                <TouchableOpacity style={styles.scanBtn} onPress={() => openCamera('ocr')} disabled={busy} activeOpacity={0.85}>
                  <Image source={CAMERA_ICON} style={styles.scanIcon} resizeMode="contain" />
                  <Text style={styles.scanBtnText}>Scan Document</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <View style={styles.rowBetween}>
                  <Text style={styles.cardTitle}>Scanned Text — Tap to Assign</Text>
                  <TouchableOpacity style={styles.clearBtn} onPress={clearScan} activeOpacity={0.8}>
                    <Text style={styles.clearBtnText}>Clear</Text>
                  </TouchableOpacity>
                </View>
                {chips.length ? (
                  <View style={styles.chipWrap}>
                    {chips.map((c, i) => (
                      <TouchableOpacity key={i} style={[styles.chip, usedChips[i] && styles.chipUsed]} onPress={() => assignChip(i, c)} disabled={!!usedChips[i]} activeOpacity={0.8}>
                        <Text style={[styles.chipText, usedChips[i] && styles.chipTextUsed]} numberOfLines={1}>{c}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : (
                  <Text style={styles.note}>No text read — type the details, or use the photo below.</Text>
                )}
              </>
            )}
          </View>

          {/* Header fields */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Inward Details</Text>
            <Text style={styles.label}>Inward Number</Text>
            <TextInput style={[styles.input, styles.inputReadonly]} value={inwardNo} editable={false} />
            {FIELDS.map(f => (
              <View key={f.key}>
                <Text style={styles.label}>{f.label} <Text style={styles.req}>*</Text></Text>
                <TextInput
                  style={[styles.input, activeField === f.key && styles.inputActive]}
                  value={form[f.key]}
                  onChangeText={t => onChange(f.key, t)}
                  onFocus={() => setActiveField(f.key)}
                  autoCapitalize={f.autoCap}
                  keyboardType={f.keyboard}
                  maxLength={f.key === 'mobileNo' ? 10 : undefined}
                  placeholder={f.label}
                  placeholderTextColor="#9AA0AA"
                />
              </View>
            ))}
          </View>

          {/* Attach challan (photo + description -> add line) */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Attach Challan</Text>
            {challanPhoto ? (
              <View style={styles.photoRow}>
                <TouchableOpacity onPress={openLocalPhoto} activeOpacity={0.8}>
                  <Image source={{ uri: 'file://' + challanPhoto }} style={styles.thumb} resizeMode="cover" />
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                  <Text style={styles.photoReady}>Photo ready to attach</Text>
                  <View style={styles.photoBtns}>
                    <TouchableOpacity style={styles.viewBtn} onPress={openLocalPhoto} activeOpacity={0.8}>
                      <Text style={styles.viewBtnText}>View</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.retakeBtn} onPress={retakeChallan} activeOpacity={0.8}>
                      <Text style={styles.retakeText}>Retake</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : (
              <TouchableOpacity style={styles.captureBtn} onPress={() => openCamera('challan')} disabled={busy} activeOpacity={0.85}>
                <Image source={CAMERA_ICON} style={styles.captureIcon} resizeMode="contain" />
                <Text style={styles.captureText}>Capture Challan's Photo</Text>
              </TouchableOpacity>
            )}

            <Text style={[styles.label, { marginTop: 12 }]}>Description <Text style={styles.req}>*</Text></Text>
            <TextInput style={styles.input} value={desc} onChangeText={setDesc} placeholder="e.g. Delivery challan" placeholderTextColor="#9AA0AA" />

            <TouchableOpacity style={[styles.addBtn, !challanPhoto && { opacity: 0.6 }]} onPress={addChallan} disabled={!challanPhoto} activeOpacity={0.85}>
              <Text style={styles.addBtnText}>+ Add Challan</Text>
            </TouchableOpacity>
            {challanPhoto ? <Text style={styles.addHint}>Adds instantly — the photo uploads in the background.</Text> : null}
          </View>

          {/* Added challans */}
          {lines.length ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Challans ({lines.length})</Text>
              {lines.map(l => (
                <View key={l.clientId} style={styles.lineRow}>
                  <Text style={styles.lineSr}>{l.id != null ? '#' + l.id : '•'}</Text>
                  <Text style={styles.lineDesc} numberOfLines={2}>{l.desc}</Text>
                  {l.status === 'uploading' ? (
                    <View style={styles.lineStatus}>
                      <ActivityIndicator size="small" color={COLORS.primaryRed} />
                      <Text style={styles.lineStatusText}>Uploading…</Text>
                    </View>
                  ) : (
                    <>
                      {l.status === 'failed' ? (
                        <TouchableOpacity onPress={() => retryLine(l)} style={styles.retryRowBtn} activeOpacity={0.8}>
                          <Text style={styles.retryRowText}>Retry</Text>
                        </TouchableOpacity>
                      ) : (
                        <TouchableOpacity onPress={() => openLinePhoto(l)} style={styles.viewBtn} activeOpacity={0.8}>
                          <Text style={styles.viewBtnText}>View</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity onPress={() => deleteLine(l)} style={styles.delBtn} activeOpacity={0.8}>
                        <Text style={styles.delBtnText}>Delete</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              ))}
            </View>
          ) : null}

          {/* Submit */}
          <TouchableOpacity
            style={[styles.button, (submitting || inwardNo === 'XXXX') && { opacity: 0.6 }]}
            onPress={submit}
            disabled={submitting || inwardNo === 'XXXX'}
            activeOpacity={0.85}
          >
            {submitting ? (
              <View style={styles.btnBusyRow}><ActivityIndicator color="#FFFFFF" /><Text style={styles.btnBusyText}>Submitting…</Text></View>
            ) : (
              <Text style={styles.buttonText}>Submit</Text>
            )}
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      {busy ? <BrandLoader title="Returnable Material Inward" caption={ocrBusy ? 'Reading document…' : 'Submitting…'} /> : null}

      {/* Challan photo viewer */}
      <Modal visible={viewerOpen} transparent animationType="fade" onRequestClose={() => setViewerOpen(false)}>
        <View style={styles.viewerBackdrop}>
          {viewerUri ? <Image source={{ uri: viewerUri }} style={styles.viewerImg} resizeMode="contain" /> : null}
          <TouchableOpacity style={styles.viewerClose} onPress={() => setViewerOpen(false)} activeOpacity={0.85}>
            <Text style={styles.viewerCloseText}>Close</Text>
          </TouchableOpacity>
        </View>
      </Modal>

      {/* Camera — standard scanner design: full-screen Modal (covers the app header), black bg, red corner frame, pill buttons — matches QrScanner */}
      {ocrOpen ? (
        <Modal visible animationType="slide" onRequestClose={() => setOcrOpen(false)}>
        {!camDevice || !hasCamPermission ? (
          <View style={styles.camPermWrap}>
            <Text style={styles.camPermMsg}>{!camDevice ? 'No camera available on this device.' : 'Camera permission is required.'}</Text>
            {!hasCamPermission ? (
              <TouchableOpacity style={styles.camPermBtn} onPress={() => openCamera(camMode)} activeOpacity={0.85}><Text style={styles.camPermBtnText}>Grant Permission</Text></TouchableOpacity>
            ) : null}
            <TouchableOpacity style={styles.camPermCancel} onPress={() => setOcrOpen(false)}><Text style={styles.camPermCancelText}>Close</Text></TouchableOpacity>
          </View>
        ) : (
          <View style={styles.camRoot}>
            <Camera ref={camRef} style={StyleSheet.absoluteFill} device={camDevice} isActive photo />
            <View style={[styles.camUi, { paddingTop: topInset + 20 }]} pointerEvents="box-none">
              <View style={styles.camTop}>
                <Text style={styles.camHintTxt}>{camMode === 'ocr' ? 'Fill the frame with the challan (to read text)' : "Capture the challan's photo"}</Text>
                {canFlip ? (
                  <TouchableOpacity style={styles.flipPill} onPress={flipCamera} activeOpacity={0.85} accessibilityLabel={camPosition === 'front' ? 'Switch to back camera' : 'Switch to front camera'}>
                    <View style={{ marginRight: 7 }}><FlipCameraIcon size={16} color="#FFFFFF" /></View>
                    <Text style={styles.flipPillText}>{camPosition === 'front' ? 'Back Camera' : 'Front Camera'}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {/* Scan-area marks only in OCR mode — shows what gets read. Challan capture is a full photo, so no frame. */}
              {camMode === 'ocr' ? (
                <View style={[styles.docFrame, { width: camFrameW, height: camFrameH }]}>
                  <View style={[styles.cnr, styles.cnrTL, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrTR, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrBL, { width: camCorner, height: camCorner }]} />
                  <View style={[styles.cnr, styles.cnrBR, { width: camCorner, height: camCorner }]} />
                </View>
              ) : (
                <View />
              )}

              <View style={styles.camBottom}>
                <TouchableOpacity style={styles.cancelPill} onPress={() => setOcrOpen(false)} activeOpacity={0.85}>
                  <Text style={styles.cancelPillText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.shutterRing} onPress={onCapture} activeOpacity={0.8} accessibilityLabel="Capture">
                  <View style={styles.shutterCore} />
                </TouchableOpacity>
                <View style={styles.camBottomSpacer} />
              </View>
            </View>
          </View>
        )}
        </Modal>
      ) : null}
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 12, paddingBottom: 160 },
  card: { backgroundColor: 'transparent', borderRadius: 14, padding: 13, borderWidth: 1.5, borderColor: 'rgba(227,0,27,0.40)', marginBottom: 10 },
  cardTitle: { fontSize: 13, fontWeight: '800', color: COLORS.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  cardSub: { color: COLORS.mediumText, fontSize: 12.5, marginBottom: 10, lineHeight: 16 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  note: { color: COLORS.mediumText, fontSize: 12.5, fontStyle: 'italic', marginTop: 4 },

  scanBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.primaryRed, borderRadius: 12, height: 46 },
  scanIcon: { width: 20, height: 20, tintColor: '#FFFFFF' },
  scanBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15, marginLeft: 8 },

  clearBtn: { borderWidth: 1, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: '#fff' },
  clearBtnText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 12.5 },

  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 2 },
  chip: { backgroundColor: '#fff', borderWidth: 1, borderColor: COLORS.inputBorder, borderRadius: 16, paddingHorizontal: 11, paddingVertical: 7, marginRight: 7, marginBottom: 7, maxWidth: '100%' },
  chipUsed: { opacity: 0.45 },
  chipText: { color: COLORS.darkText, fontSize: 12.5 },
  chipTextUsed: { textDecorationLine: 'line-through' },

  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5, marginTop: 10 },
  req: { color: COLORS.primaryRed, fontWeight: '700' },
  input: { backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: COLORS.inputBorder, fontSize: 15, color: COLORS.darkText, minHeight: 46 },
  inputReadonly: { backgroundColor: '#F7F7F8', color: COLORS.mediumText, fontWeight: '700' },
  inputActive: { borderColor: COLORS.primaryRed, borderWidth: 1.5 },

  captureBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff', borderWidth: 2, borderStyle: 'dashed', borderColor: 'rgba(227,0,27,0.45)', borderRadius: 12, height: 52 },
  captureIcon: { width: 20, height: 20, tintColor: COLORS.primaryRed },
  captureText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 14.5, marginLeft: 8 },
  photoRow: { flexDirection: 'row', alignItems: 'center' },
  thumb: { width: 64, height: 64, borderRadius: 10, marginRight: 12, borderWidth: 1, borderColor: COLORS.inputBorder, backgroundColor: '#eee' },
  photoReady: { color: '#1F7A3D', fontWeight: '700', fontSize: 13 },
  photoBtns: { flexDirection: 'row', marginTop: 6 },
  retakeBtn: { alignSelf: 'flex-start', borderWidth: 1, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: '#fff' },
  retakeText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 12.5 },

  addBtn: { backgroundColor: COLORS.primaryRed, borderRadius: 12, alignItems: 'center', paddingVertical: 12, marginTop: 14 },
  addBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  addHint: { color: COLORS.mediumText, fontSize: 11.5, textAlign: 'center', marginTop: 7 },

  lineStatus: { flexDirection: 'row', alignItems: 'center' },
  lineStatusText: { color: COLORS.mediumText, fontSize: 12.5, fontWeight: '600', marginLeft: 6 },
  retryRowBtn: { borderWidth: 1, borderColor: '#B36B00', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fff', marginRight: 8 },
  retryRowText: { color: '#B36B00', fontWeight: '700', fontSize: 12.5 },

  lineRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  lineSr: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 13, width: 42 },
  lineDesc: { color: COLORS.darkText, fontSize: 13.5, flex: 1, paddingRight: 8 },
  delBtn: { borderWidth: 1, borderColor: 'rgba(227,0,27,0.40)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fff' },
  delBtnText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 12.5 },
  viewBtn: { borderWidth: 1, borderColor: 'rgba(31,122,61,0.45)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fff', marginRight: 8 },
  viewBtnText: { color: '#1F7A3D', fontWeight: '700', fontSize: 12.5 },

  viewerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
  viewerImg: { width: '92%', height: '80%' },
  viewerClose: { position: 'absolute', bottom: 40, backgroundColor: COLORS.primaryRed, borderRadius: 12, paddingHorizontal: 28, paddingVertical: 11 },
  viewerCloseText: { color: '#fff', fontWeight: '700', fontSize: 15 },

  button: { backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingVertical: 13, alignItems: 'center', marginTop: 6 },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },

  // Standard scanner-style camera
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
});

export default VendorMatInwardScreen;
