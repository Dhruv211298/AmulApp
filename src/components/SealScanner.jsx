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
import { Camera, useCameraDevice } from 'react-native-vision-camera';
import TextRecognition from '@react-native-ml-kit/text-recognition';
import Svg, { Path } from 'react-native-svg';
import { COLORS } from '../theme';
import useSafeTopInset from '../hooks/useSafeTopInset';
import useResponsive from '../hooks/useResponsive';

// Reusable scan-to-fill camera for short codes (tanker seal numbers).
// Format-agnostic by design: it does NOT enforce any length or character
// pattern (seal numbers may be digits-only or alphanumeric). Accuracy comes
// from a tight capture frame, not a regex. One clear candidate auto-returns;
// several candidates are shown as tap chips; the caller's field stays editable.
//
// Props:
//   visible   bool
//   title     string  — e.g. "Valve Seal" (shown in the hint)
//   maxLen    number?  — optional cap (used only for NFC seals)
//   onResult(text)     — chosen seal text
//   onClose()

const FlipCameraIcon = ({ size = 16, color = '#FFFFFF' }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <Path d="M23 4v6h-6M1 20v-6h6" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    <Path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);

// ML Kit result -> de-duplicated candidate tokens. No pattern is applied:
// we only uppercase, trim surrounding punctuation, and drop 1-char noise.
// Each line contributes the whole line AND its whitespace-split tokens, so a
// code read as "AB 1234" yields "AB1234"? No — kept as separate candidates
// ("AB", "1234", and the whole line "AB 1234"); the guard picks the right one.
const candidatesFromOcr = (result, maxLen) => {
  const seen = {};
  const out = [];
  const push = raw => {
    let s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().toUpperCase();
    s = s.replace(/^[^A-Z0-9]+/, '').replace(/[^A-Z0-9]+$/, ''); // trim edge noise only
    if (maxLen && s.length > maxLen) s = s.slice(0, maxLen);
    if (s.length >= 2 && !seen[s]) { seen[s] = 1; out.push(s); }
  };
  if (result) {
    const lines = [];
    (result.blocks || []).forEach(b => (b.lines || []).forEach(l => lines.push(l.text)));
    if (lines.length === 0 && result.text) String(result.text).split(/\r?\n/).forEach(l => lines.push(l));
    lines.forEach(line => {
      push(line);
      String(line).split(/\s+/).forEach(push);
    });
  }
  return out;
};

const SealScanner = ({ visible, title, maxLen, onResult, onClose }) => {
  const camRef = useRef(null);
  const [camPosition, setCamPosition] = useState('back');
  const backDevice = useCameraDevice('back');
  const frontDevice = useCameraDevice('front');
  const camDevice = camPosition === 'front' ? frontDevice : backDevice;
  const canFlip = !!backDevice && !!frontDevice;
  const flipCamera = () => setCamPosition(p => (p === 'front' ? 'back' : 'front'));

  const [hasPermission, setHasPermission] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState(null); // null = camera, [] / [..] = picker

  const topInset = useSafeTopInset();
  const { shortEdge, scale } = useResponsive();
  const camFrameW = Math.round(Math.min(scale(330), shortEdge * 0.9));
  const camFrameH = Math.round(camFrameW * 0.5); // short, wide frame for a seal number
  const camCorner = Math.round(camFrameW * 0.1);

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
      requestPerm();
    }
  }, [visible, requestPerm]);

  const capture = async () => {
    if (!camRef.current || busy) return;
    let path = '';
    try {
      const photo = await camRef.current.takePhoto({ qualityPrioritization: 'quality' });
      path = photo.path;
    } catch (e) {
      return;
    }
    setBusy(true);
    try {
      const result = await TextRecognition.recognize(path.startsWith('file://') ? path : 'file://' + path);
      const found = candidatesFromOcr(result, maxLen);
      if (found.length === 1) {
        onResult(found[0]);
        onClose();
      } else {
        setCandidates(found); // 0 -> "nothing read", >1 -> picker
      }
    } catch (e) {
      setCandidates([]);
    } finally {
      setBusy(false);
    }
  };

  const pick = text => {
    onResult(text);
    onClose();
  };

  const hint = `Fill the frame with the ${title || 'seal'} number`;

  return (
    <Modal visible={!!visible} animationType="slide" onRequestClose={onClose}>
      {!camDevice || !hasPermission ? (
        <View style={styles.permWrap}>
          <Text style={styles.permMsg}>{!camDevice ? 'No camera available on this device.' : 'Camera permission is required.'}</Text>
          {!hasPermission ? (
            <TouchableOpacity style={styles.permBtn} onPress={requestPerm} activeOpacity={0.85}><Text style={styles.permBtnText}>Grant Permission</Text></TouchableOpacity>
          ) : null}
          <TouchableOpacity style={styles.permCancel} onPress={onClose}><Text style={styles.permCancelText}>Close</Text></TouchableOpacity>
        </View>
      ) : (
        <View style={styles.root}>
          <Camera ref={camRef} style={StyleSheet.absoluteFill} device={camDevice} isActive={!candidates} photo />

          {/* Candidate picker overlay (shown after a capture with 0 or >1 reads) */}
          {candidates ? (
            <View style={[styles.pickWrap, { paddingTop: topInset + 20 }]}>
              <Text style={styles.pickTitle}>{candidates.length ? 'Tap the correct reading' : 'No text could be read'}</Text>
              <ScrollView contentContainerStyle={styles.chipsWrap} keyboardShouldPersistTaps="handled">
                {candidates.map((c, i) => (
                  <TouchableOpacity key={c + i} style={styles.chip} onPress={() => pick(c)} activeOpacity={0.85}>
                    <Text style={styles.chipText}>{c}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <View style={styles.pickBtns}>
                <TouchableOpacity style={styles.pillBtn} onPress={() => setCandidates(null)} activeOpacity={0.85}>
                  <Text style={styles.pillBtnText}>Rescan</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.pillBtn} onPress={onClose} activeOpacity={0.85}>
                  <Text style={styles.pillBtnText}>Type Manually</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={[styles.ui, { paddingTop: topInset + 20 }]} pointerEvents="box-none">
              <View style={styles.top}>
                <Text style={styles.hintTxt}>{hint}</Text>
                {canFlip ? (
                  <TouchableOpacity style={styles.flipPill} onPress={flipCamera} activeOpacity={0.85}>
                    <View style={{ marginRight: 7 }}><FlipCameraIcon size={16} color="#FFFFFF" /></View>
                    <Text style={styles.flipPillText}>{camPosition === 'front' ? 'Back Camera' : 'Front Camera'}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              <View style={[styles.frame, { width: camFrameW, height: camFrameH }]}>
                <View style={[styles.cnr, styles.cnrTL, { width: camCorner, height: camCorner }]} />
                <View style={[styles.cnr, styles.cnrTR, { width: camCorner, height: camCorner }]} />
                <View style={[styles.cnr, styles.cnrBL, { width: camCorner, height: camCorner }]} />
                <View style={[styles.cnr, styles.cnrBR, { width: camCorner, height: camCorner }]} />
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
  hintTxt: { color: '#FFFFFF', fontWeight: '600', fontSize: 16, textAlign: 'center', textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  flipPill: { flexDirection: 'row', alignItems: 'center', marginTop: 14, backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)', borderRadius: 50, paddingHorizontal: 18, paddingVertical: 9 },
  flipPillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },

  frame: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderRadius: 16 },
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

  // Candidate picker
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

export default SealScanner;
