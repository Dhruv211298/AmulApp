import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Alert,
  Image,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Path, Circle, Line, Polyline } from 'react-native-svg';
import { apiPostText } from '../services/api';
import { getItem, setItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';

// Cache the rights string per employee so the hub opens instantly on repeat
// visits; it is still re-validated in the background on every open.
const RIGHTS_CACHE_PREFIX = 'wh_rights_';

// ---------------------------------------------------------------------------
// Warehouse Management — the hub opened by the single "Warehouse Management"
// sidebar item. It fetches the employee's warehouse rights string
// (amul_mobile_app_group_emp.vc_spec_condition, group 18, via
// warehouse_rights.php) and shows only the options the user is allowed to use.
//
// VISIBILITY RULE: an option shows when its `code` appears in the rights string
// (case-insensitive substring, so "E+L+O+R", "ELOR" or "E,L,O,R" all work).
//
// Warehouse right codes (vc_spec_condition):
//   E = Entry (Pallet Stock Entry)   L = Location (Pallet Position)
//   O = Out Entry (Stock Out)        R = Report
// Only Entry is ported so far; the rest show with their icon and a "coming
// soon" tap. As each lands, set its `route` + `available: true`.
// ---------------------------------------------------------------------------
const NAVY = '#1F2A44';
const GREEN = '#1FA85A';

// Pallet Stock Entry uses the Amul pallet illustration; the rest use SVG icons.
const PALLET_IMG = require('../assets/pallet_stock.png');
const LOCATION_IMG = require('../assets/pallet_location.png');
const STOCKOUT_IMG = require('../assets/pallet_out.png');
const REPORT_IMG = require('../assets/pallet_report.png');

const OPTIONS = [
  { key: 'palletStockEntry', label: 'Pallet Stock Entry',   desc: 'Add stock into the Pallet',          route: 'PalletStockEntry', code: 'E', available: true,  img: PALLET_IMG },
  { key: 'palletPosition',   label: 'Pallet Position Entry', desc: 'Assign a location to a loaded pallet', route: 'PalletPositionEntry', code: 'L', available: true,  img: LOCATION_IMG },
  { key: 'palletStockOut',   label: 'Stock Out Entry',       desc: 'Remove pallet from warehouse',         route: 'PalletStockOut',  code: 'O', available: true,  img: STOCKOUT_IMG },
  { key: 'stockReport',      label: 'Stock Report',          desc: 'View stock movement report',           route: 'PalletStockReport', code: 'R', available: true,  img: REPORT_IMG },
];

const hasRight = (rights, code) =>
  !code || String(rights || '').toUpperCase().indexOf(String(code).toUpperCase()) !== -1;

// White-stroke icons drawn on the coloured tile.
const TileIcon = ({ name, size = 22 }) => {
  const c = '#FFFFFF';
  const sw = 2;
  const common = { stroke: c, strokeWidth: sw, strokeLinecap: 'round', strokeLinejoin: 'round' };
  switch (name) {
    case 'pin':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" fill="none" {...common} />
          <Circle cx={12} cy={10} r={3} fill="none" {...common} />
        </Svg>
      );
    case 'out':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" fill="none" {...common} />
          <Polyline points="16 17 21 12 16 7" fill="none" {...common} />
          <Line x1={21} y1={12} x2={9} y2={12} {...common} />
        </Svg>
      );
    case 'chart':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Line x1={6} y1={20} x2={6} y2={14} {...common} />
          <Line x1={12} y1={20} x2={12} y2={4} {...common} />
          <Line x1={18} y1={20} x2={18} y2={10} {...common} />
        </Svg>
      );
    case 'box':
    default:
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"
            fill="none"
            {...common}
          />
          <Path d="M3.27 6.96 12 12.01l8.73-5.05M12 22.08V12" fill="none" {...common} />
        </Svg>
      );
  }
};

// A tile that measures itself and sizes its icon to the card's smaller side,
// so the icon scales correctly whatever the card's shape (full-screen single,
// wide-short stacked, or small 2x2).
const WarehouseTile = ({ o, tileStyle, onPress }) => {
  const [icon, setIcon] = useState(90);
  return (
    <TouchableOpacity
      style={tileStyle}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={o.label}
      onLayout={e => {
        const { width, height } = e.nativeEvent.layout;
        // Size mostly by width (cards are portrait), but cap by height so a
        // wide/short card can't overflow. Clamped so it never gets tiny/huge.
        const s = Math.max(64, Math.min(width * 0.72, height * 0.5, 190));
        if (Math.abs(s - icon) > 1) setIcon(s);
      }}
    >
      {o.img ? (
        <Image source={o.img} style={{ width: icon, height: icon, marginBottom: 10 }} resizeMode="contain" />
      ) : (
        <View
          style={{
            width: icon * 0.82,
            height: icon * 0.82,
            borderRadius: 18,
            backgroundColor: o.tint,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 10,
          }}
        >
          <TileIcon name={o.icon} size={icon * 0.42} />
        </View>
      )}
      <Text style={styles.tileLabel} numberOfLines={2}>{o.label}</Text>
      <Text style={styles.tileDesc} numberOfLines={2}>{o.desc}</Text>
    </TouchableOpacity>
  );
};

const WarehouseManagementScreen = ({ navigation }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rights, setRights] = useState('');

  // background=true: refresh silently behind already-shown (cached) options.
  const load = useCallback(async (background = false) => {
    if (!background) { setLoading(true); setError(''); }
    try {
      const employeeId = (await getItem(KEYS.userId)) || '';
      const res = await apiPostText(
        ENDPOINTS.warehouseRights,
        { employee_id: employeeId },
        { timeoutMs: 8000 },
      );
      const val = String(res || '').trim();
      setRights(val);
      setError('');
      if (employeeId) setItem(RIGHTS_CACHE_PREFIX + employeeId, val);
    } catch (e) {
      // A background failure keeps the cached options on screen.
      if (!background && !(e && e.sessionExpired)) setError('Internet is not available.');
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const employeeId = (await getItem(KEYS.userId)) || '';
      const cached = employeeId ? await getItem(RIGHTS_CACHE_PREFIX + employeeId) : null;
      if (!mounted) return;
      if (cached !== null) {
        setRights(cached);     // show instantly from cache…
        setLoading(false);
        load(true);            // …and re-validate in the background
      } else {
        load(false);           // first time ever — show the loader
      }
    })();
    return () => { mounted = false; };
  }, [load]);

  const visible = OPTIONS.filter(o => hasRight(rights, o.code));

  // Columns by count: 1-2 options stack full-width; 3-4 use two columns.
  // Every row flex-fills the screen height, so cards always fill the space.
  const n = visible.length;
  const cols = n <= 2 ? 1 : 2;
  const rows = [];
  for (let i = 0; i < n; i += cols) rows.push(visible.slice(i, i + cols));

  const openOption = o => {
    if (o.available && o.route) navigation.navigate(o.route);
    else Alert.alert(o.label, 'This option is coming soon.');
  };

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      <View style={[styles.container, styles.content]}>
        <Text style={styles.cardTitle}>Warehouse Management</Text>

        {loading ? (
          <View style={styles.centerRow}>
            <ActivityIndicator size="small" color={COLORS.primaryRed} />
            <Text style={styles.centerText}>Loading your options…</Text>
          </View>
        ) : error ? (
          <View style={styles.msgBox}>
            <Text style={styles.msgText}>{error}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => load(false)} activeOpacity={0.85}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : visible.length === 0 ? (
          <View style={styles.msgBox}>
            <Text style={styles.msgText}>You don't have access to any warehouse options.</Text>
          </View>
        ) : (
          <View style={styles.gridWrap}>
            {rows.map((row, ri) => {
              const full = row.length === cols;
              return (
                <View key={ri} style={styles.gridRow}>
                  {row.map(o => (
                    <WarehouseTile
                      key={o.key}
                      o={o}
                      tileStyle={[styles.tile, full ? styles.tileFull : styles.tileHalf]}
                      onPress={() => openOption(o)}
                    />
                  ))}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 16, paddingBottom: 40 },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 16,
  },

  centerRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 24, justifyContent: 'center' },
  centerText: { marginLeft: 8, color: COLORS.muted, fontSize: 14 },

  msgBox: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 20 },
  msgText: { color: COLORS.mediumText, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  retryBtn: { marginTop: 16, backgroundColor: COLORS.primaryRed, borderRadius: 50, paddingHorizontal: 26, paddingVertical: 11 },
  retryText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },

  // Responsive grid that flex-fills the screen. Rows are flex:1 (equal height),
  // tiles flex:1 in a full row (equal width) or half-width + centred when a row
  // is short (e.g. the 3rd card), so every card stays the same size.
  gridWrap: { flex: 1 },
  gridRow: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  tile: {
    margin: 7,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#EFEFF1',
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  tileFull: { flex: 1 },                          // fills its share of the row
  tileHalf: { flexGrow: 0, flexBasis: '50%' },    // half-width, centred in a short row
  tileImg: { width: '58%', aspectRatio: 1, maxWidth: 200, maxHeight: 200, marginBottom: 12 },
  tileIconWrap: {
    width: '46%',
    aspectRatio: 1,
    maxWidth: 96,
    maxHeight: 96,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  tileLabel: { fontSize: 14.5, fontWeight: '800', color: COLORS.darkText, textAlign: 'center' },
  tileDesc: { fontSize: 11.5, color: COLORS.muted, textAlign: 'center', marginTop: 5, lineHeight: 15 },
});

export default WarehouseManagementScreen;
