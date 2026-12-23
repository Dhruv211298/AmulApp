import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  FlatList,
  TextInput,
  RefreshControl,
  Platform,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import { ENDPOINTS } from '../config';

const FETCH_TIMEOUT = 8000;
const AUTO_REFRESH_MS = 60000;
const HEADER_H = 46;
const PAGE_SIZES = [10, 25, 50, 100];

const TABS = [
  { key: 'status', label: 'Warehouse Status' },
  { key: 'in', label: "Today's IN" },
  { key: 'out', label: "Today's OUT" },
];

// Column model. date2's header is dynamic (Position vs Empty date).
const baseColumns = [
  { key: 'pallet_no', label: 'Pallet No', width: 120, align: 'left', type: 'text' },
  { key: 'material_code', label: 'Material Code', width: 130, align: 'left', type: 'text' },
  { key: 'batch_no', label: 'Batch No', width: 110, align: 'right', type: 'text' },
  { key: 'qty', label: 'Quantity (C/s)', width: 110, align: 'right', type: 'num' },
  { key: 'load_date', label: 'Pallet Load Date', width: 165, align: 'right', type: 'date' },
  { key: 'location', label: 'Location', width: 110, align: 'left', type: 'text' },
  { key: 'date2', label: 'Pallet Position Date', width: 170, align: 'right', type: 'date' },
  { key: 'remark', label: 'Remark', width: 160, align: 'left', type: 'text' },
];

// "dd-mm-yyyy HH:MM:SS" -> epoch ms (for sorting); 0 when blank/unparseable.
const parseDMY = s => {
  if (!s) return 0;
  const m = String(s).match(/(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}):(\d{2}):(\d{2}))?/);
  if (!m) return 0;
  return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
};

const csvCell = v => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

const PalletStockReportScreen = () => {
  const insets = useSafeAreaInsets();
  const [employeeId, setEmployeeId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [activeTab, setActiveTab] = useState('status');
  const [rows, setRows] = useState([]);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('load_date');
  const [sortDir, setSortDir] = useState('desc');

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [ready, setReady] = useState(false);   // session (plant code) loaded
  const [tableH, setTableH] = useState(0);      // measured table viewport height
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);

  const sessionRef = useRef({ employeeId: '', plantCode: '' });
  const reqIdRef = useRef(0);

  const columns = baseColumns.map(c =>
    c.key === 'date2'
      ? { ...c, label: activeTab === 'out' ? 'Pallet Empty Date' : 'Pallet Position Date' }
      : c,
  );
  const totalWidth = columns.reduce((w, c) => w + c.width, 0);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [id, pc] = await Promise.all([getItem(KEYS.userId), getItem(KEYS.plantCode)]);
      if (!mounted) return;
      const s = { employeeId: id ? String(id).trim() : '', plantCode: pc ? String(pc).trim() : '' };
      sessionRef.current = s;
      setEmployeeId(s.employeeId);
      setPlantCode(s.plantCode);
      setReady(true);   // only now is plant_code available for fetching
    })();
    return () => { mounted = false; };
  }, []);

  // ---- Fetch --------------------------------------------------------------
  const fetchRows = useCallback(async (tab, { silent } = {}) => {
    const myId = ++reqIdRef.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const res = await apiPost(
        ENDPOINTS.report,
        {
          type: tab,
          employee_id: sessionRef.current.employeeId,
          plant_code: sessionRef.current.plantCode,
        },
        { timeoutMs: FETCH_TIMEOUT },
      );
      if (myId !== reqIdRef.current) return; // a newer request superseded this one
      const data = Array.isArray(res) ? res : res && Array.isArray(res.data) ? res.data : [];
      setRows(data);
      setError(null);
    } catch (e) {
      if (myId !== reqIdRef.current) return;
      if (!(e && e.sessionExpired)) setError('Internet is not available. Pull down to retry.');
    } finally {
      if (myId === reqIdRef.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  // Initial + on tab change — only once the plant code is loaded.
  useEffect(() => { if (ready) fetchRows(activeTab); }, [ready, activeTab, fetchRows]);

  // Reset to the first page whenever the view changes shape.
  useEffect(() => { setPage(0); }, [activeTab, search, sortKey, sortDir, pageSize]);

  // Auto-refresh every 60s while focused; cleared on blur/unmount.
  useFocusEffect(
    useCallback(() => {
      if (!ready) return undefined;
      const timer = setInterval(() => { fetchRows(activeTab, { silent: true }); }, AUTO_REFRESH_MS);
      return () => clearInterval(timer);
    }, [ready, activeTab, fetchRows]),
  );

  const onRefresh = () => { setRefreshing(true); fetchRows(activeTab, { silent: true }); };

  // ---- Filter + sort (client-side) ---------------------------------------
  const q = search.trim().toLowerCase();
  let view = rows;
  if (q) {
    view = rows.filter(r =>
      columns.some(c => String(r[c.key] == null ? '' : r[c.key]).toLowerCase().includes(q)),
    );
  }
  const col = columns.find(c => c.key === sortKey) || columns[0];
  view = [...view].sort((a, b) => {
    let av = a[col.key];
    let bv = b[col.key];
    let cmp;
    if (col.type === 'num') {
      cmp = (Number(av) || 0) - (Number(bv) || 0);
    } else if (col.type === 'date') {
      cmp = parseDMY(av) - parseDMY(bv);
    } else {
      cmp = String(av == null ? '' : av).localeCompare(String(bv == null ? '' : bv));
    }
    return sortDir === 'asc' ? cmp : -cmp;
  });

  // Pagination (client-side) over the filtered + sorted view.
  const total = view.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const curPage = Math.min(page, pageCount - 1);
  const pageRows = view.slice(curPage * pageSize, curPage * pageSize + pageSize);
  const startN = total === 0 ? 0 : curPage * pageSize + 1;
  const endN = Math.min(total, (curPage + 1) * pageSize);

  const onSort = key => {
    if (key === sortKey) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  // ---- Export (CSV) -------------------------------------------------------
  const exportCsv = async () => {
    if (!view.length) { Alert.alert('Stock Report', 'Nothing to export.'); return; }

    // Dependencies are loaded lazily so a missing native module never crashes
    // the screen — only the export needs them.
    let RNFS, Share;
    try { RNFS = require('react-native-fs'); } catch (e) { RNFS = null; }
    try { Share = require('react-native-share').default; } catch (e) { Share = null; }

    const header = columns.map(c => csvCell(c.label)).join(',');
    const body = view
      .map(r => columns.map(c => csvCell(r[c.key])).join(','))
      .join('\n');
    const csv = '\uFEFF' + header + '\n' + body; // BOM so Excel reads UTF-8

    const stamp = new Date();
    const pad = n => String(n).padStart(2, '0');
    const name =
      `StockReport_${activeTab}_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}` +
      `_${pad(stamp.getHours())}${pad(stamp.getMinutes())}.csv`;

    if (!RNFS) { Alert.alert('Stock Report', 'Export is unavailable on this build.'); return; }

    try {
      const path = `${RNFS.CachesDirectoryPath}/${name}`;
      await RNFS.writeFile(path, csv, 'utf8');
      if (Share) {
        await Share.open({
          url: (Platform.OS === 'android' ? 'file://' : '') + path,
          type: 'text/csv',
          filename: name,
          failOnCancel: false,
        });
      } else {
        // No share module installed yet — still save it and tell the user where.
        const dest = `${RNFS.DownloadDirectoryPath || RNFS.DocumentDirectoryPath}/${name}`;
        try { await RNFS.copyFile(path, dest); } catch (e) {}
        Alert.alert('Saved', `Report saved as:\n${name}\n\n(Add react-native-share for a share sheet.)`);
      }
    } catch (e) {
      if (!(e && String(e.message || e).toLowerCase().includes('cancel'))) {
        Alert.alert('Stock Report', 'Could not export the report.');
      }
    }
  };

  // ---- Render -------------------------------------------------------------
  const renderHeader = () => (
    <View style={styles.headerRow}>
      {columns.map(c => (
        <TouchableOpacity
          key={c.key}
          style={[styles.hCell, { width: c.width }]}
          onPress={() => onSort(c.key)}
          activeOpacity={0.7}
        >
          <Text style={styles.hText} numberOfLines={2}>
            {c.label}
            {sortKey === c.key ? (sortDir === 'asc' ? '  ▲' : '  ▼') : ''}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  const renderRow = ({ item, index }) => (
    <View style={[styles.dataRow, index % 2 === 1 && styles.zebra]}>
      {columns.map(c => (
        <Text
          key={c.key}
          style={[styles.dCell, { width: c.width }]}
          numberOfLines={2}
        >
          {item[c.key] == null ? '' : String(item[c.key])}
        </Text>
      ))}
    </View>
  );

  return (
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
      {/* Tabs */}
      <View style={styles.tabBar}>
        {TABS.map(t => {
          const on = t.key === activeTab;
          return (
            <TouchableOpacity
              key={t.key}
              style={[styles.tab, on && styles.tabOn]}
              onPress={() => {
                if (t.key !== activeTab) {
                  setActiveTab(t.key);
                  setSearch('');
                  setRows([]);     // clear the old tab's rows immediately…
                  setError(null);  // …and show the loader until the new data loads
                }
              }}
              activeOpacity={0.85}
            >
              <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={1}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Search + export */}
      <View style={styles.toolRow}>
        <TextInput
          style={styles.search}
          value={search}
          onChangeText={setSearch}
          placeholder="Search…"
          placeholderTextColor="#9AA0AA"
          autoCorrect={false}
        />
        <TouchableOpacity style={styles.exportBtn} onPress={exportCsv} activeOpacity={0.85}>
          <Text style={styles.exportText}>Export</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.count}>
        {total === 0 ? 'Showing 0 records' : `Showing ${startN}–${endN} of ${total}`}
        {q ? ' (filtered)' : ''}
      </Text>

      {/* Table — measure the available height so the inner FlatList (nested in a
          horizontal ScrollView) has a bounded height instead of collapsing. */}
      <View style={styles.tableWrap} onLayout={e => setTableH(e.nativeEvent.layout.height)}>
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View style={{ width: totalWidth }}>
            {renderHeader()}
            <FlatList
              data={pageRows}
              style={{ height: Math.max(0, tableH - HEADER_H) }}
              keyExtractor={(item, i) => `${item.pallet_no}-${i}`}
              renderItem={renderRow}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.primaryRed]} />}
              ListEmptyComponent={
                !loading ? (
                  <View style={[styles.empty, { width: totalWidth }]}>
                    <Text style={styles.emptyText}>{error ? error : 'No records found.'}</Text>
                  </View>
                ) : null
              }
              initialNumToRender={20}
              windowSize={11}
            />
          </View>
        </ScrollView>

        {loading && !refreshing ? (
          <View style={styles.loaderWrap} pointerEvents="none">
            <ActivityIndicator size="large" color={COLORS.primaryRed} />
          </View>
        ) : null}
      </View>

      {/* Pagination bar */}
      <View style={[styles.pager, { paddingBottom: Math.max(insets.bottom, 8) + 8 }]}>
        <View style={styles.pageSizes}>
          <Text style={styles.pageSizeLabel}>Rows</Text>
          {PAGE_SIZES.map(sz => (
            <TouchableOpacity
              key={sz}
              style={[styles.szChip, sz === pageSize && styles.szChipOn]}
              onPress={() => setPageSize(sz)}
              activeOpacity={0.85}
            >
              <Text style={[styles.szText, sz === pageSize && styles.szTextOn]}>{sz}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.pageNav}>
          <TouchableOpacity
            style={[styles.navBtn, curPage <= 0 && styles.navDisabled]}
            disabled={curPage <= 0}
            onPress={() => setPage(curPage - 1)}
            activeOpacity={0.85}
          >
            <Text style={styles.navText}>‹ Prev</Text>
          </TouchableOpacity>
          <Text style={styles.pageInfo}>{curPage + 1} / {pageCount}</Text>
          <TouchableOpacity
            style={[styles.navBtn, curPage >= pageCount - 1 && styles.navDisabled]}
            disabled={curPage >= pageCount - 1}
            onPress={() => setPage(curPage + 1)}
            activeOpacity={0.85}
          >
            <Text style={styles.navText}>Next ›</Text>
          </TouchableOpacity>
        </View>
      </View>
    </LinearGradient>
  );
};

const RED = COLORS.primaryRed;

const styles = StyleSheet.create({
  tabBar: { flexDirection: 'row', padding: 10, paddingBottom: 4 },
  tab: {
    flex: 1,
    paddingVertical: 10,
    marginHorizontal: 3,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E6E6EA',
    alignItems: 'center',
  },
  tabOn: { backgroundColor: RED, borderColor: RED },
  tabText: { fontSize: 12.5, fontWeight: '700', color: COLORS.mediumText },
  tabTextOn: { color: '#FFFFFF' },

  toolRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingTop: 6 },
  search: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'ios' ? 10 : 8,
    fontSize: 14,
    color: COLORS.darkText,
  },
  exportBtn: {
    marginLeft: 8,
    backgroundColor: RED,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  exportText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },

  count: { paddingHorizontal: 12, paddingVertical: 6, fontSize: 12, color: COLORS.muted, fontWeight: '600' },

  tableWrap: { flex: 1, marginHorizontal: 10, marginBottom: 6, borderRadius: 10, overflow: 'hidden', borderWidth: 1, borderColor: '#E2E4E9', backgroundColor: '#FFFFFF' },

  pager: { alignItems: 'center', paddingHorizontal: 12, paddingTop: 6 },
  pageSizes: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  pageSizeLabel: { fontSize: 12, color: COLORS.muted, fontWeight: '700', marginRight: 8 },
  szChip: { minWidth: 40, alignItems: 'center', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: '#E6E6EA', backgroundColor: '#FFFFFF', marginHorizontal: 4 },
  szChipOn: { backgroundColor: RED, borderColor: RED },
  szText: { fontSize: 12.5, fontWeight: '800', color: COLORS.mediumText },
  szTextOn: { color: '#FFFFFF' },
  pageNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  navBtn: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 9, backgroundColor: RED },
  navDisabled: { backgroundColor: '#D9B3B6', opacity: 0.6 },
  navText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  pageInfo: { marginHorizontal: 18, fontSize: 13.5, fontWeight: '800', color: COLORS.darkText },

  headerRow: { flexDirection: 'row', backgroundColor: RED, height: HEADER_H },
  hCell: { paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center', borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: 'rgba(255,255,255,0.25)' },
  hText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '800', textAlign: 'center' },

  dataRow: { flexDirection: 'row', backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#F0E6E6' },
  zebra: { backgroundColor: '#FFF4F4' },
  dCell: { paddingVertical: 10, paddingHorizontal: 8, fontSize: 12, color: COLORS.darkText, textAlign: 'center', textAlignVertical: 'center', borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: '#F0E6E6' },

  empty: { paddingVertical: 40, paddingHorizontal: 20, alignItems: 'center' },
  emptyText: { color: COLORS.muted, fontSize: 13.5, fontWeight: '600', textAlign: 'center' },

  loaderWrap: { position: 'absolute', top: HEADER_H, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});

export default PalletStockReportScreen;
