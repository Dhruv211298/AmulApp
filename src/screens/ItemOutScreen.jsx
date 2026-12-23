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

// The bin QR can be any symbology; accept the common ones (the old screen used
// ALL_CODE_TYPES).
const SCAN_CODE_TYPES = ['qr', 'ean-13', 'ean-8', 'code-128', 'code-39', 'code-93'];

// ---------------------------------------------------------------------------
// Item Out — native replacement for the old StoreItemOut hybrid
// (store/itemout.php + insertitemout.php). Issues stock from one bin.
//
//   Scan a bin QR of the form  plant;section;material;location  -> the server
//   returns the current Available Qty + the item / location / section details
//   (read-only). The officer enters the Quantity (Out) and submits; the server
//   records a negative movement, guarded so you can't issue more than on hand.
//
//   One endpoint, action chosen by `rtype` (item_out.php):
//     stock -> available qty + details   save -> record the issue
// ---------------------------------------------------------------------------
const ItemOutScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');

  const [stock, setStock] = useState(null); // null until a bin is scanned + loaded
  const [outQty, setOutQty] = useState('');

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const id = await getItem(KEYS.userId);
      if (mounted && id) setLoginUserId(String(id).trim());
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const resetAll = () => {
    setStock(null);
    setOutQty('');
  };

  // Scan -> parse "plant;section;material;location" -> fetch the bucket's stock.
  const onQrScanned = useCallback(async scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    if (!raw) {
      Alert.alert(MSG.QR_UNREADABLE.title, MSG.QR_UNREADABLE.message);
      return;
    }
    const parts = raw.split(';').map(p => p.trim());
    if (parts.length < 4 || parts[0] === '' || parts[1] === '' || parts[2] === '' || parts[3] === '') {
      Alert.alert('Item Out', 'This QR is not a valid bin code (expected plant;section;material;location).');
      return;
    }
    const payload = { plant: parts[0], section: parts[1], material: parts[2], location: parts[3] };

    setIsLoading(true);
    setStock(null);
    setOutQty('');
    try {
      const resp = await apiPost(ENDPOINTS.itemOut, { rtype: 'stock', ...payload });
      if (!(resp && String(resp.statusCode) === '200')) {
        Alert.alert('Item Out', (resp && resp.message) || 'Could not read the stock.');
        return;
      }
      setStock({
        plant_code: String(resp.plant_code || payload.plant),
        section_code: String(resp.section_code || payload.section),
        section_name: String(resp.section_name || ''),
        item_code: String(resp.item_code || payload.material),
        item_desc: String(resp.item_desc || ''),
        location_code: String(resp.location_code || payload.location),
        location_name: String(resp.location_name || ''),
        available_qty: Number(resp.available_qty || 0),
      });
    } catch (e) {
      if (!(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  const submit = () => {
    if (!stock) return;
    const qty = Number(outQty);
    if (outQty.trim() === '' || isNaN(qty)) {
      Alert.alert('Item Out', 'Enter a valid Out Quantity.');
      return;
    }
    if (qty <= 0) {
      Alert.alert('Item Out', 'Out Quantity must be greater than zero.');
      return;
    }
    if (qty > stock.available_qty) {
      Alert.alert('Item Out', `Out Quantity cannot exceed the available stock (${stock.available_qty}).`);
      return;
    }

    Alert.alert(
      'Confirm Item Out',
      `Issue ${qty} of ${stock.item_code} - ${stock.item_desc}\nfrom ${stock.location_name || stock.location_code} (${stock.section_name})?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Issue', style: 'default', onPress: () => doSave(qty) },
      ],
    );
  };

  const doSave = async qty => {
    setIsSaving(true);
    try {
      const resp = await apiPost(ENDPOINTS.itemOut, {
        rtype: 'save',
        plant: stock.plant_code,
        section: stock.section_code,
        material: stock.item_code,
        location: stock.location_code,
        out_qty: String(qty),
      });
      if (!(resp && String(resp.statusCode) === '200')) {
        Alert.alert('Item Out', (resp && resp.message) || 'Could not save the item out.');
        return;
      }
      Alert.alert('Item Out', resp.message || 'Saved.', [
        { text: 'OK', onPress: resetAll },
      ]);
    } catch (e) {
      if (!(e && e.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const readField = (label, value) => (
    <View style={styles.fieldBlock}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.readBox}>
        <Text style={styles.readText} numberOfLines={2}>
          {value === '' || value === null || value === undefined ? '—' : String(value)}
        </Text>
      </View>
    </View>
  );

  const scanButton = (label) => (
    <TouchableOpacity
      style={styles.scanBtn}
      onPress={() => setIsScannerOpen(true)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel="Scan bin QR code"
    >
      <Image source={QR_ICON} style={styles.qrImg} />
      <Text style={styles.scanBtnText}>{label}</Text>
    </TouchableOpacity>
  );

  return (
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
            <Text style={styles.cardTitle}>Item Out</Text>

            {!stock && !isLoading && (
              <>
                <Text style={styles.hint}>Scan the QR to issue stock from a location.</Text>
                {scanButton('Scan QR')}
              </>
            )}

            {isLoading && (
              <View style={styles.centerRow}>
                <ActivityIndicator size="small" color={COLORS.primaryRed} />
                <Text style={styles.centerText}>Reading stock…</Text>
              </View>
            )}

            {stock && !isLoading && (
              <>
                {readField('Plant Code', stock.plant_code)}
                {readField('Section Name', stock.section_name)}
                {readField('Item Code', stock.item_code)}
                {readField('Item Description', stock.item_desc)}
                {readField('Location Name', stock.location_name)}
                {readField('Available Quantity', stock.available_qty)}

                <View style={styles.fieldBlock}>
                  <Text style={styles.fieldLabel}>
                    Quantity (Out) <Text style={styles.req}>*</Text>
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={outQty}
                    onChangeText={setOutQty}
                    placeholder="Quantity to issue"
                    placeholderTextColor="#9AA0AA"
                    keyboardType="numeric"
                    autoCorrect={false}
                  />
                </View>

                <TouchableOpacity
                  style={[styles.submitBtn, isSaving && { opacity: 0.6 }]}
                  onPress={submit}
                  disabled={isSaving}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Submit item out"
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

                <TouchableOpacity
                  style={styles.rescanBtn}
                  onPress={() => setIsScannerOpen(true)}
                  activeOpacity={0.8}
                >
                  <Text style={styles.rescanText}>Scan another bin</Text>
                </TouchableOpacity>
              </>
            )}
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
            hint="Align the bin QR code within the frame"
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
  hint: { fontSize: 14, color: COLORS.mediumText, marginBottom: 16, lineHeight: 20 },

  centerRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14 },
  centerText: { marginLeft: 8, color: COLORS.muted, fontSize: 14 },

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

  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 13,
  },
  scanBtnText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15, marginLeft: 9 },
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

  rescanBtn: { alignItems: 'center', paddingVertical: 14, marginTop: 4 },
  rescanText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 14 },
});

export default ItemOutScreen;
