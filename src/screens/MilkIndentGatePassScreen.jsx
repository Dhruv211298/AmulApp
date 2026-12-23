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
  ActivityIndicator,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

// --- Config flag -----------------------------------------------------------
// The web form locks Qty (Actual) to EXACTLY the required qty (min == max).
// Default keeps that behaviour: Qty (Actual) is read-only and equals required.
// Set true to let the guard enter a different actual qty (positive integer).
const ALLOW_QTY_OVERRIDE = true;

// Inline searchable dropdown used for Location and Product.
const SearchSelect = ({
  label, required, placeholder, disabled, loading, text, onChangeText, open,
  onToggle, items, getKey, getLabel, onPick, emptyText, selectedLabel, error,
}) => {
  const q = String(text || '').toUpperCase().trim();
  const isSelectionText = selectedLabel && text === selectedLabel;
  const filtered = q && !isSelectionText
    ? items.filter(it => getLabel(it).toUpperCase().includes(q))
    : items;
  return (
    <View style={{ marginTop: 11 }}>
      <Text style={styles.label}>
        {label} {required ? <Text style={styles.req}>*</Text> : null}
      </Text>
      <View style={[styles.input, styles.selectField, error && styles.inputError]}>
        <TextInput
          style={styles.searchInline}
          value={text}
          onChangeText={onChangeText}
          onFocus={() => { if (!disabled && !loading) onToggle(true); }}
          editable={!disabled && !loading}
          placeholder={disabled ? placeholder : loading ? 'Loading…' : placeholder}
          placeholderTextColor="#9AA0AA"
          autoCapitalize="characters"
          autoCorrect={false}
          accessibilityLabel={label}
        />
        {loading ? (
          <ActivityIndicator size="small" color={COLORS.primaryRed} />
        ) : (
          <TouchableOpacity
            onPress={() => { if (!disabled) onToggle(!open); }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.caret}>{open ? '▲' : '▼'}</Text>
          </TouchableOpacity>
        )}
      </View>
      {open ? (
        <View style={styles.suggestBox}>
          <ScrollView style={styles.suggestScroll} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {filtered.length ? (
              filtered.map((it, i) => (
                <TouchableOpacity
                  key={`${getKey(it)}-${i}`}
                  style={[styles.suggestRow, i > 0 && styles.suggestDivider]}
                  onPress={() => onPick(it)}
                  activeOpacity={0.7}
                >
                  <Text style={styles.suggestCode} numberOfLines={1}>{getLabel(it)}</Text>
                </TouchableOpacity>
              ))
            ) : (
              <Text style={styles.suggestEmpty}>{items.length ? 'No match' : emptyText}</Text>
            )}
          </ScrollView>
        </View>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
};

// Milk Indent Gate Pass — native replacement for upd_gp_milkindent.php.
// Cascade: Movement Type (In/Out) -> Location -> Product -> required qty loads
// and pre-fills Qty (Actual). Submit UPDATEs today's planned dispatch row.
const MilkIndentGatePassScreen = () => {
  const [mvType, setMvType] = useState(''); // 'In' | 'Out'

  const [locations, setLocations] = useState([]);
  const [locText, setLocText] = useState('');
  const [locId, setLocId] = useState('');
  const [locLoading, setLocLoading] = useState(false);

  const [products, setProducts] = useState([]);
  const [prodText, setProdText] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodLoading, setProdLoading] = useState(false);

  const [qtyRequired, setQtyRequired] = useState('');
  const [qtyActual, setQtyActual] = useState('');
  const [qtyLoading, setQtyLoading] = useState(false);

  const [openField, setOpenField] = useState(null); // 'loc' | 'prod' | null
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [loginUserId, setLoginUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');

  const locLabelRef = useRef('');
  const prodLabelRef = useRef('');
  const locReqId = useRef(0);
  const prodReqId = useRef(0);
  const qtyReqId = useRef(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [uid, dev] = await Promise.all([getItem(KEYS.userId), getDeviceId()]);
      if (!alive) return;
      setLoginUserId((uid || '').trim());
      setDeviceId((dev || '').toString().trim());
    })();
    return () => { alive = false; };
  }, []);

  // ----- Resets -----------------------------------------------------------
  const clearProductDown = useCallback(() => {
    setProducts([]);
    setProdText('');
    setProdName('');
    prodLabelRef.current = '';
    setQtyRequired('');
    setQtyActual('');
  }, []);

  const clearLocationDown = useCallback(() => {
    setLocations([]);
    setLocText('');
    setLocId('');
    locLabelRef.current = '';
    clearProductDown();
  }, [clearProductDown]);

  // ----- Loaders ----------------------------------------------------------
  const loadLocations = async type => {
    const reqId = ++locReqId.current;
    setLocLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.milkIndent, { rtype: 1, type });
      if (reqId !== locReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setLocations(rows);
    } catch (e) {
      if (reqId === locReqId.current) {
        setLocations([]);
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === locReqId.current) setLocLoading(false);
    }
  };

  const loadProducts = async (nuId, type) => {
    const reqId = ++prodReqId.current;
    setProdLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.milkIndent, { rtype: 2, nu_id: nuId, type });
      if (reqId !== prodReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      setProducts(rows);
    } catch (e) {
      if (reqId === prodReqId.current) {
        setProducts([]);
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === prodReqId.current) setProdLoading(false);
    }
  };

  const loadRequiredQty = async (productName, locationId, type) => {
    const reqId = ++qtyReqId.current;
    setQtyLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.milkIndent, {
        rtype: 3,
        product_nm: productName,
        location_id: locationId,
        type,
      });
      if (reqId !== qtyReqId.current) return;
      const rows = resp && Array.isArray(resp.data) ? resp.data : Array.isArray(resp) ? resp : [];
      const q = rows.length ? String(rows[0].nu_qty_delivered) : '';
      setQtyRequired(q);
      setQtyActual(q); // pre-fill actual with required (web behaviour)
    } catch (e) {
      if (reqId === qtyReqId.current) {
        setQtyRequired('');
        setQtyActual('');
        if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      if (reqId === qtyReqId.current) setQtyLoading(false);
    }
  };

  // ----- Cascade handlers -------------------------------------------------
  const onPickMovement = type => {
    if (type === mvType) return;
    setMvType(type);
    setOpenField(null);
    setErrors({});
    clearLocationDown();
    loadLocations(type);
  };

  const onLocText = t => {
    setLocText(t);
    setOpenField('loc');
    if (locId && t !== locLabelRef.current) {
      setLocId('');
      clearProductDown();
    }
    setErrors(prev => (prev.location ? { ...prev, location: undefined } : prev));
  };

  const onPickLocation = item => {
    locLabelRef.current = item.vc_location || '';
    setLocId(String(item.nu_id));
    setLocText(item.vc_location || '');
    setOpenField(null);
    clearProductDown();
    loadProducts(item.nu_id, mvType);
  };

  const onProdText = t => {
    setProdText(t);
    setOpenField('prod');
    if (prodName && t !== prodLabelRef.current) {
      setProdName('');
      setQtyRequired('');
      setQtyActual('');
    }
    setErrors(prev => (prev.product ? { ...prev, product: undefined } : prev));
  };

  const onPickProduct = item => {
    const name = item.vc_product_name || '';
    prodLabelRef.current = name;
    setProdName(name);
    setProdText(name);
    setOpenField(null);
    setQtyRequired('');
    setQtyActual('');
    loadRequiredQty(name, locId, mvType);
  };

  const onQtyActualChange = t => {
    setQtyActual(String(t || '').replace(/[^0-9]/g, ''));
    setErrors(prev => (prev.qty ? { ...prev, qty: undefined } : prev));
  };

  // ----- Validate + submit ------------------------------------------------
  const validate = () => {
    const next = {};
    if (mvType !== 'In' && mvType !== 'Out') next.movement = 'Select a movement type';
    if (!locId) next.location = 'Select a location';
    if (!prodName) next.product = 'Select a product';
    const a = String(qtyActual || '').trim();
    if (!a) next.qty = 'Actual qty is required';
    else if (!/^\d+$/.test(a) || parseInt(a, 10) <= 0) next.qty = 'Enter a valid qty (positive number)';
    else if (!ALLOW_QTY_OVERRIDE && qtyRequired !== '' && a !== String(qtyRequired)) {
      next.qty = `Qty must equal the required ${qtyRequired}`;
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const resetForNext = () => {
    setOpenField(null);
    setErrors({});
    clearLocationDown();
    if (mvType) loadLocations(mvType); // the submitted row drops out of the list
  };

  const submit = async () => {
    if (!loginUserId) {
      return Alert.alert(MSG.SESSION_MISSING.title, MSG.SESSION_MISSING.message);
    }
    if (!validate()) return;

    setIsSubmitting(true);
    try {
      const resp = await apiPost(ENDPOINTS.milkIndent, {
        rtype: 4,
        movementType: mvType,
        locationNo: locId,
        productName: prodName,
        qty: String(qtyActual).trim(),
        userid: loginUserId,
        imei: deviceId,
      });
      const ok = resp && String(resp.status).toLowerCase() === 'ok';
      const msg = (resp && resp.message) || (ok ? 'Data submitted successfully.' : 'Data submission failed.');
      if (ok) {
        Alert.alert('Success', msg, [{ text: 'OK', onPress: resetForNext }]);
      } else {
        Alert.alert('Could not submit', msg);
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const showForm = !!mvType;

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
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Milk Indent Gate Pass</Text>

            {/* Movement type */}
            <Text style={styles.label}>
              Movement Type <Text style={styles.req}>*</Text>
            </Text>
            <View style={styles.segmentRow}>
              {['In', 'Out'].map(t => {
                const active = mvType === t;
                return (
                  <TouchableOpacity
                    key={t}
                    style={[styles.segment, active && styles.segmentActive]}
                    onPress={() => onPickMovement(t)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{t}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {errors.movement ? <Text style={styles.errorText}>{errors.movement}</Text> : null}

            {showForm ? (
              <>
                <SearchSelect
                  label="Location"
                  required
                  placeholder={locLoading ? 'Loading…' : 'Search or select location'}
                  disabled={!mvType}
                  loading={locLoading}
                  text={locText}
                  onChangeText={onLocText}
                  open={openField === 'loc'}
                  onToggle={o => setOpenField(o ? 'loc' : null)}
                  items={locations}
                  getKey={it => it.nu_id}
                  getLabel={it => it.vc_location || ''}
                  onPick={onPickLocation}
                  emptyText="No pending locations today"
                  selectedLabel={locLabelRef.current}
                  error={errors.location}
                />

                <SearchSelect
                  label="Product Name"
                  required
                  placeholder={!locId ? 'Select location first' : 'Search or select product'}
                  disabled={!locId}
                  loading={prodLoading}
                  text={prodText}
                  onChangeText={onProdText}
                  open={openField === 'prod'}
                  onToggle={o => setOpenField(o ? 'prod' : null)}
                  items={products}
                  getKey={it => it.vc_product_name}
                  getLabel={it => it.vc_product_name || ''}
                  onPick={onPickProduct}
                  emptyText="No products for this location"
                  selectedLabel={prodLabelRef.current}
                  error={errors.product}
                />

                {/* Qty (Required) — read-only */}
                <Text style={[styles.label, { marginTop: 11 }]}>Qty (Required)</Text>
                <View style={styles.qtyReqRow}>
                  <TextInput
                    style={[styles.input, styles.inputLocked, { flex: 1 }]}
                    value={qtyRequired}
                    editable={false}
                    placeholder={qtyLoading ? 'Loading…' : 'Select product'}
                    placeholderTextColor="#9AA0AA"
                  />
                  {qtyLoading ? (
                    <ActivityIndicator style={{ marginLeft: 10 }} size="small" color={COLORS.primaryRed} />
                  ) : null}
                </View>

                {/* Qty (Actual) */}
                <Text style={[styles.label, { marginTop: 11 }]}>
                  Qty (Actual) <Text style={styles.req}>*</Text>
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    !ALLOW_QTY_OVERRIDE && styles.inputLocked,
                    errors.qty && styles.inputError,
                  ]}
                  value={qtyActual}
                  onChangeText={onQtyActualChange}
                  editable={ALLOW_QTY_OVERRIDE}
                  placeholder="Actual gate quantity"
                  placeholderTextColor="#9AA0AA"
                  keyboardType="number-pad"
                  returnKeyType="done"
                  accessibilityLabel="Actual quantity"
                />
                {!ALLOW_QTY_OVERRIDE ? (
                  <Text style={styles.note}>Locked to the required quantity.</Text>
                ) : null}
                {errors.qty ? <Text style={styles.errorText}>{errors.qty}</Text> : null}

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
              </>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 12, paddingBottom: 48 },
  card: {
    backgroundColor: 'transparent',
    borderRadius: 14,
    padding: 13,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
    marginBottom: 10,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 10,
  },
  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 5, fontSize: 13.5 },
  req: { color: COLORS.primaryRed, fontWeight: '800' },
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
  inputLocked: { backgroundColor: '#F3F4F6', color: COLORS.mediumText },
  inputError: { borderColor: COLORS.primaryRed },
  errorText: { color: COLORS.primaryRed, fontSize: 12.5, marginTop: 6, fontWeight: '600' },
  note: { color: COLORS.mediumText, fontSize: 12.5, marginTop: 6, fontStyle: 'italic' },

  // Movement segmented control
  segmentRow: { flexDirection: 'row' },
  segment: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.primaryRed,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    backgroundColor: '#FFFFFF',
  },
  segmentActive: { backgroundColor: COLORS.primaryRed },
  segmentText: { color: COLORS.primaryRed, fontWeight: '700', fontSize: 15 },
  segmentTextActive: { color: '#FFFFFF' },

  // Inline searchable select
  selectField: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  searchInline: { flex: 1, fontSize: 15, color: COLORS.darkText, padding: 0 },
  caret: { color: COLORS.muted, fontSize: 12, marginLeft: 8 },
  suggestBox: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
  },
  suggestScroll: { maxHeight: 220 },
  suggestRow: { paddingHorizontal: 12, paddingVertical: 11 },
  suggestDivider: { borderTopWidth: 1, borderTopColor: COLORS.line },
  suggestCode: { fontSize: 14, fontWeight: '700', color: COLORS.darkText },
  suggestEmpty: { paddingHorizontal: 12, paddingVertical: 12, color: COLORS.muted, fontSize: 13 },

  qtyReqRow: { flexDirection: 'row', alignItems: 'center' },

  button: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 16,
  },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default MilkIndentGatePassScreen;
