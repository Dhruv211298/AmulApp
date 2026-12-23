import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Camera, useCameraDevice, useCodeScanner } from 'react-native-vision-camera';
import TextRecognition from '@react-native-ml-kit/text-recognition';
import { COLORS } from '../theme';
import useSafeTopInset from '../hooks/useSafeTopInset';
import useResponsive from '../hooks/useResponsive';

// ---------------------------------------------------------------------------
// CodeScanModal — a reusable CAPTURE-based scanner for the Pallet Stock Entry
// screen (pallet no / SKU code). It does NOT auto-return on first detection:
// the operator aims and taps CAPTURE, then picks the correct reading.
//
// On CAPTURE it analyses ONE frame:
//   1. BARCODE/QR first — the live code scanner keeps the most recent decoded
//      codes in a ref; if any were seen, they are the candidates.
//   2. OCR fallback — if no code was seen, a still photo is taken and ML Kit
//      text recognition lists each readable line as a candidate.
// One clear candidate auto-returns; several are shown as tap chips.
//
// Props:
//   visible   bool
//   title     string  — e.g. "Scan Pallet No" (shown as the hint)
//   onResult(value)   — the chosen value (caller uppercases/validates)
//   onClose()
// ---------------------------------------------------------------------------

// The symbologies to accept. All are valid vision-camera v4 CodeType names.
const CODE_TYPES = [
  'qr',
  'code-128',
  'code-39',
  'code-93',
  'ean-13',
  'ean-8',
  'upc-a',
  'upc-e',
  'data-matrix',
  'pdf-417',
  'aztec',
];

// De-duplicate + normalise a list of raw strings into candidate tokens.
const normalizeList = raws => {
  const seen = {};
  const out = [];
  (raws || []).forEach(raw => {
    let s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().toUpperCase();
    s = s.replace(/^[^A-Z0-9]+/, '').replace(/[^A-Z0-9]+$/, ''); // trim edge noise only
    if (s.length >= 2 && !seen[s]) { seen[s] = 1; out.push(s); }
  });
  return out;
};

// ML Kit result -> candidate lines (whole lines only; codes are usually one line).
const candidatesFromOcr = result => {
  const lines = [];
  if (result) {
    (result.blocks || []).forEach(b => (b.lines || []).forEach(l => lines.push(l.text)));
    if (lines.length === 0 && result.text) {
      String(result.text).split(/\r?\n/).forEach(l => lines.push(l));
    }
  }
  return normalizeList(lines);
};

const CodeScanModal = ({ visible, title, onResult, onClose }) => {
  const camRef = useRef(null);
  const device = useCameraDevice('back');

  const [hasPermission, setHasPermission] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState(null); // null = camera, [] / [..] = picker
  const [codeSeen, setCodeSeen] = useState(false);

  // Latest decoded barcode values, kept fresh by the live scanner but only
  // consumed when the operator taps CAPTURE (so it is not "continuous").
  const lastCodesRef = useRef([]);

  const topInset = useSafeTopInset();
  const { shortEdge, scale } = useResponsive();
  const frameW = Math.round(Math.min(scale(330), shortEdge * 0.9));
  const frameH = Math.round(frameW * 0.62);
  const corner = Math.round(frameW * 0.1);

  const requestPerm = useCallback(async () => {
    try {
      const status = await Camera.requestCameraPermission();
      setHasPermission(status === 'granted' || status === 'authorized');
    } catch (e) {}
  }, []);

  useEffect(() => {
    if (visible) {
      setCandidates(null);
      setBusy(false);
      setCodeSeen(false);
      lastCodesRef.current = [];
      requestPerm();
    }
  }, [visible, requestPerm]);

  const codeScanner = useCodeScanner({
    codeTypes: CODE_TYPES,
    onCodeScanned: codes => {
      const vals = (codes || [])
        .map(c => (c && c.value ? String(c.value) : ''))
        .filter(v => v !== '');
      if (vals.length) {
        lastCodesRef.current = vals;
        if (!codeSeen) setCodeSeen(true);
      }
    },
  });

  const capture = async () => {
    if (busy) return;

    // 1) Barcode path — use whatever the live scanner has already decoded.
    const codes = normalizeList(lastCodesRef.current);
    if (codes.length === 1) { onResult(codes[0]); onClose(); return; }
    if (codes.length > 1) { setCandidates(codes); return; }

    // 2) OCR fallback — take a still and read text from it.
    if (!camRef.current) { setCandidates([]); return; }
    let path = '';
    try {
      const photo = await camRef.current.takePhoto({ qualityPrioritization: 'quality' });
      path = photo.path;
    } catch (e) {
      return;
    }
    setBusy(true);
    try {
      const result = await TextRecognition.recognize(
        path.startsWith('file://') ? path : 'file://' + path,
      );
      const found = candidatesFromOcr(result);
      if (found.length === 1) { onResult(found[0]); onClose(); }
      else { setCandidates(found); } // 0 -> "nothing read", >1 -> picker
    } catch (e) {
      setCandidates([]);
    } finally {
      setBusy(false);
    }
  };

  const pick = value => { onResult(value); onClose(); };

  const rescan = () => {
    lastCodesRef.current = [];
    setCodeSeen(false);
    setCandidates(null);
  };

  return (
    <Modal visible={!!visible} animationType="slide" onRequestClose={onClose}>
      {!device || !hasPermission ? (
        <View style={styles.permWrap}>
          <Text style={styles.permMsg}>
            {!device ? 'No camera available on this device.' : 'Camera permission is required.'}
          </Text>
          {!hasPermission ? (
            <TouchableOpacity style={styles.permBtn} onPress={requestPerm} activeOpacity={0.85}>
              <Text style={styles.permBtnText}>Grant Permission</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity style={styles.permCancel} onPress={onClose}>
            <Text style={styles.permCancelText}>Close</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.root}>
          <Camera
            ref={camRef}
            style={StyleSheet.absoluteFill}
            device={device}
            isActive={!candidates}
            photo
            codeScanner={candidates ? undefined : codeScanner}
          />

          {candidates ? (
            <View style={[styles.pickWrap, { paddingTop: topInset + 20 }]}>
              <Text style={styles.pickTitle}>
                {candidates.length ? 'Tap the correct reading' : 'Nothing could be read'}
              </Text>
              <ScrollView contentContainerStyle={styles.chipsWrap} keyboardShouldPersistTaps="handled">
                {candidates.map((c, i) => (
                  <TouchableOpacity key={c + i} style={styles.chip} onPress={() => pick(c)} activeOpacity={0.85}>
                    <Text style={styles.chipText}>{c}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <View style={styles.pickBtns}>
                <TouchableOpacity style={styles.pillBtn} onPress={rescan} activeOpacity={0.85}>
                  <Text style={styles.pillBtnText}>Rescan</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.pillBtn} onPress={onClose} activeOpacity={0.85}>
                  <Text style={styles.pillBtnText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={[styles.ui, { paddingTop: topInset + 20 }]} pointerEvents="box-none">
              <View style={styles.top}>
                <Text style={styles.hintTxt}>{title || 'Scan code'}</Text>
                <Text style={styles.subTxt}>
                  {codeSeen ? 'Barcode detected — tap Capture' : 'Align the code, then tap Capture'}
                </Text>
              </View>

              <View style={[styles.frame, { width: frameW, height: frameH }, codeSeen && styles.frameOn]}>
                <View style={[styles.cnr, styles.cnrTL, { width: corner, height: corner }]} />
                <View style={[styles.cnr, styles.cnrTR, { width: corner, height: corner }]} />
                <View style={[styles.cnr, styles.cnrBL, { width: corner, height: corner }]} />
                <View style={[styles.cnr, styles.cnrBR, { width: corner, height: corner }]} />
              </View>

              <View style={styles.bottom}>
                <TouchableOpacity style={styles.cancelPill} onPress={onClose} activeOpacity={0.85}>
                  <Text style={styles.cancelPillText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.shutterRing} onPress={capture} activeOpacity={0.8} accessibilityLabel="Capture">
                  {busy ? <ActivityIndicator color="#FFFFFF" /> : <View style={styles.shutterCore} />}
                </TouchableOpacity>
                <View style={styles.bottomSpacer} />
              </View>
            </View>
          )}
        </View>
      )}
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  ui: { flex: 1, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, paddingBottom: 44 },
  top: { alignItems: 'center' },
  hintTxt: { color: '#FFFFFF', fontWeight: '700', fontSize: 17, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  subTxt: { color: 'rgba(255,255,255,0.9)', fontWeight: '600', fontSize: 13, textAlign: 'center', marginTop: 8 },

  frame: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderRadius: 16 },
  frameOn: { borderColor: 'rgba(60,220,90,0.5)' },
  cnr: { position: 'absolute', borderColor: COLORS.primaryRed },
  cnrTL: { top: -2, left: -2, borderTopWidth: 5, borderLeftWidth: 5, borderTopLeftRadius: 16 },
  cnrTR: { top: -2, right: -2, borderTopWidth: 5, borderRightWidth: 5, borderTopRightRadius: 16 },
  cnrBL: { bottom: -2, left: -2, borderBottomWidth: 5, borderLeftWidth: 5, borderBottomLeftRadius: 16 },
  cnrBR: { bottom: -2, right: -2, borderBottomWidth: 5, borderRightWidth: 5, borderBottomRightRadius: 16 },

  bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' },
  cancelPill: { width: 96, alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)', borderRadius: 50, paddingVertical: 12 },
  cancelPillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  shutterRing: { width: 74, height: 74, borderRadius: 50, borderWidth: 4, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.22)' },
  shutterCore: { width: 56, height: 56, borderRadius: 50, backgroundColor: '#FFFFFF' },
  bottomSpacer: { width: 96 },

  pickWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.82)', paddingHorizontal: 24, paddingBottom: 40 },
  pickTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700', textAlign: 'center', marginBottom: 18 },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  chip: { backgroundColor: '#FFFFFF', borderRadius: 12, paddingHorizontal: 18, paddingVertical: 12, margin: 5 },
  chipText: { color: COLORS.darkText, fontWeight: '800', fontSize: 16, letterSpacing: 1 },
  pickBtns: { flexDirection: 'row', justifyContent: 'center', gap: 14, marginTop: 24 },
  pillBtn: { backgroundColor: 'rgba(255,255,255,0.15)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.5)', borderRadius: 50, paddingHorizontal: 22, paddingVertical: 12 },
  pillBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },

  permWrap: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', padding: 32 },
  permMsg: { color: '#FFFFFF', fontSize: 15, textAlign: 'center', lineHeight: 22 },
  permBtn: { marginTop: 22, backgroundColor: COLORS.primaryRed, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 50 },
  permBtnText: { color: '#FFFFFF', fontWeight: '700' },
  permCancel: { marginTop: 18 },
  permCancelText: { color: 'rgba(255,255,255,0.8)', fontSize: 14, fontWeight: '600' },
});

export default CodeScanModal;
