import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Alert,
  TextInput,
  Image,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import QrScanner from '../components/QrScanner';
import ScannerBoundary from '../components/ScannerBoundary';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

const QR_ICON = require('../assets/qr_scan.png');

// A store location/material QR may be a plain code or a delimited string, so
// accept the common 1D/2D symbologies (the old screen used ALL_CODE_TYPES).
const SCAN_CODE_TYPES = ['qr', 'ean-13', 'ean-8', 'code-128', 'code-39', 'code-93'];

// ---------------------------------------------------------------------------
// Material Master (SAP) — native replacement for the old StoreMaterialMst.java.
//
//   Registers a QR code -> material mapping for the officer's plant: the plant
//   is auto-filled (resolved server-side from the login), the officer enters
//   the Material Code + SAP Section and scans the location QR, then saves. The
//   server duplicate-guards on plant + QR.
//
//   One endpoint, action chosen by `rtype` (store_material_mst.php):
//     init -> { plant_code }       save -> insert the mapping
// ---------------------------------------------------------------------------
const StoreMaterialMstScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [materialCode, setMaterialCode] = useState('');
  const [storageLocation, setStorageLocation] = useState('');
  const [sapSection, setSapSection] = useState('');
  const [qrCode, setQrCode] = useState('');

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Load the session, show the cached plant instantly, then confirm from server.
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [id, plant] = await Promise.all([
        getItem(KEYS.userId),
        getItem(KEYS.plantCode),
      ]);
      if (!mounted) return;
      if (id) setLoginUserId(String(id).trim());
      if (plant) setPlantCode(String(plant).trim().toUpperCase());
      try {
        const resp = await apiPost(ENDPOINTS.storeMaterialMst, { rtype: 'init' });
        if (mounted && resp && String(resp.statusCode) === '200' && resp.plant_code) {
          setPlantCode(String(resp.plant_code).trim().toUpperCase());
        }
      } catch (e) {
        // Non-fatal — the cached plant still shows; save re-resolves it anyway.
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const onQrScanned = useCallback(scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    if (!raw) {
      Alert.alert(MSG.QR_UNREADABLE.title, MSG.QR_UNREADABLE.message);
      return;
    }
    setQrCode(raw);
  }, []);

  const save = () => {
    if (materialCode.trim() === '') {
      Alert.alert('Material Master', 'Enter the Material Code.');
      return;
    }
    if (qrCode.trim() === '') {
      Alert.alert('Material Master', 'Scan the QR Code.');
      return;
    }

    Alert.alert(
      'Confirm',
      `Register QR "${qrCode}" for material ${materialCode.toUpperCase()} (plant ${plantCode || '-'})?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Save', style: 'default', onPress: doSave },
      ],
    );
  };

  const doSave = async () => {
    setIsSaving(true);
    try {
      const resp = await apiPost(ENDPOINTS.storeMaterialMst, {
        rtype: 'save',
        material_code: materialCode.trim().toUpperCase(),
        storage_location: storageLocation.trim(),
        sap_section: sapSection.trim(),
        qr_code: qrCode.trim(),
      });
      if (!(resp && String(resp.statusCode) === '200')) {
        Alert.alert('Material Master', (resp && resp.message) || 'Could not save.');
        return;
      }
      if (resp.plant_code) setPlantCode(String(resp.plant_code).trim().toUpperCase());
      // Clear for the next entry (keep the plant).
      setMaterialCode('');
      setStorageLocation('');
      setSapSection('');
      setQrCode('');
      Alert.alert('Material Master', resp.message || 'Saved.');
    } catch (e) {
      if (!(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    // Standard app background: soft red-to-white gradient, transparent card.
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Material Master (SAP)</Text>

            {/* Plant Code — auto-filled, read-only */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>Plant Code</Text>
              <View style={styles.readBox}>
                <Text style={styles.readText}>{plantCode || '—'}</Text>
              </View>
            </View>

            {/* Material Code */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>
                Material Code <Text style={styles.req}>*</Text>
              </Text>
              <TextInput
                style={styles.input}
                value={materialCode}
                onChangeText={t => setMaterialCode(t.toUpperCase())}
                placeholder="Material Code"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>

            {/* Storage Location */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>Storage Location</Text>
              <TextInput
                style={styles.input}
                value={storageLocation}
                onChangeText={t => setStorageLocation(t.toUpperCase())}
                placeholder="Storage Location"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>

            {/* SAP Section */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>SAP Section</Text>
              <TextInput
                style={styles.input}
                value={sapSection}
                onChangeText={t => setSapSection(t.toUpperCase())}
                placeholder="K1STOR"
                placeholderTextColor="#9AA0AA"
                autoCapitalize="characters"
                autoCorrect={false}
              />
            </View>

            {/* QR Code — scanned (editable fallback) */}
            <View style={styles.fieldBlock}>
              <Text style={styles.fieldLabel}>
                QR Code ID <Text style={styles.req}>*</Text>
              </Text>
              <View style={styles.qrRow}>
                <TextInput
                  style={[styles.input, styles.qrInput]}
                  value={qrCode}
                  onChangeText={setQrCode}
                  placeholder="Scan the QR code"
                  placeholderTextColor="#9AA0AA"
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={6}
                />
                <TouchableOpacity
                  style={styles.scanBtnInline}
                  onPress={() => setIsScannerOpen(true)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Scan QR code"
                >
                  <Image source={QR_ICON} style={styles.qrImg} />
                  <Text style={styles.scanBtnInlineText}>Scan</Text>
                </TouchableOpacity>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.submitBtn, isSaving && { opacity: 0.6 }]}
              onPress={save}
              disabled={isSaving}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Save material mapping"
            >
              {isSaving ? (
                <View style={styles.btnBusyRow}>
                  <ActivityIndicator color="#FFF" />
                  <Text style={styles.btnBusyText}>Saving…</Text>
                </View>
              ) : (
                <Text style={styles.submitBtnText}>Submit</Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {isScannerOpen && (
        <ScannerBoundary
          onClose={() => setIsScannerOpen(false)}
          message="The scanner couldn't start on this device. Please try again."
        >
          <QrScanner
            visible
            hint="Align the material / location QR code within the frame"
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
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 16, paddingBottom: 120 },
  card: {
    backgroundColor: 'transparent',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 16,
  },

  fieldBlock: { marginBottom: 14 },
  fieldLabel: { fontSize: 13, color: COLORS.mediumText, fontWeight: '700', marginBottom: 7 },
  req: { color: COLORS.primaryRed },

  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 15,
    color: COLORS.darkText,
    minHeight: 48,
  },
  readBox: {
    backgroundColor: '#EEF0F3',
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    justifyContent: 'center',
    minHeight: 48,
  },
  readText: { fontSize: 15, color: COLORS.darkText, fontWeight: '700' },

  // QR row: input + Scan button on one line.
  qrRow: { flexDirection: 'row', alignItems: 'center' },
  qrInput: { flex: 1, marginRight: 10 },
  scanBtnInline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 12,
    paddingHorizontal: 16,
    minHeight: 48,
  },
  scanBtnInlineText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 14, marginLeft: 7 },
  qrImg: { width: 20, height: 20, tintColor: '#FFFFFF' },

  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 14,
    marginTop: 6,
  },
  submitBtnText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default StoreMaterialMstScreen;
