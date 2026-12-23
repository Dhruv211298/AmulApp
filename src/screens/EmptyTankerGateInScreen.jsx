import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Alert,
} from 'react-native';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { COLORS } from '../theme';
import SelectField from '../components/SelectField';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

// Security-gate "Empty Tanker In" (gate-in / return leg of a tanker trip).
//   nu_status lifecycle: 1 = VCU Out -> 2 = Gate Out -> 3 = Gate In.
//   This screen does 2 -> 3 only.
//   1. Load the tankers that are gated out (status 2) and destined for the
//      guard's plant (eligibility is matched on DESTINATION).
//   2. Pick one from a searchable dropdown -> show its read-only details.
//   3. "Gate In Entry" (confirmed) -> mark it gated in and free it in the master.
// Plant is derived server-side from the logged-in employee; nothing here is
// trusted from the client.
const INFO_FIELDS = [
  { key: 'date', label: 'Date' },
  { key: 'ticket_no', label: 'Ticket No' },
  { key: 'source', label: 'Source' },
  { key: 'destination', label: 'Destination' },
  { key: 'trip_type', label: 'Trip Type' },
  { key: 'tare_weight', label: 'Tare Weight' },
];

const EmptyTankerGateInScreen = () => {
  const [loginUserId, setLoginUserId] = useState('');
  const [plantCode, setPlantCode] = useState('');

  const [tankers, setTankers] = useState([]);       // string[]
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  const [selected, setSelected] = useState('');     // tanker no
  const [detail, setDetail] = useState(null);       // read-only detail object
  const [detailLoading, setDetailLoading] = useState(false);

  const [gating, setGating] = useState(false);

  const loadList = useCallback(async (uid, pc) => {
    setListLoading(true);
    setListError('');
    try {
      const resp = await apiPost(ENDPOINTS.vcuTankerTrack, {
        rtype: 'gatein_list',
        employee_id: uid,
        plant_code: pc,
      });
      if (resp && String(resp.statusCode) === '200' && Array.isArray(resp.tankers)) {
        setTankers(resp.tankers);
      } else {
        setTankers([]);
        setListError((resp && resp.message) || 'Could not load tankers.');
      }
    } catch (e) {
      if (!(e && e.sessionExpired)) setListError(MSG.NETWORK.message);
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const id = ((await getItem(KEYS.userId)) || '').trim();
      const pc = ((await getItem(KEYS.plantCode)) || '').trim();
      if (!mounted) return;
      setLoginUserId(id);
      setPlantCode(pc);
      loadList(id, pc);
    })();
    return () => {
      mounted = false;
    };
  }, [loadList]);

  const clearSelection = () => {
    setSelected('');
    setDetail(null);
  };

  const onSelectTanker = async tankerNo => {
    if (!tankerNo) {
      clearSelection();
      return;
    }
    setSelected(tankerNo);
    setDetail(null);
    setDetailLoading(true);
    try {
      const resp = await apiPost(ENDPOINTS.vcuTankerTrack, {
        rtype: 'gatein_detail',
        employee_id: loginUserId,
        plant_code: plantCode,
        tanker_no: tankerNo,
      });
      if (resp && String(resp.statusCode) === '200') {
        setDetail(resp);
      } else {
        clearSelection();
        Alert.alert('Not available', (resp && resp.message) || 'No details found for this tanker.');
      }
    } catch (e) {
      clearSelection();
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setDetailLoading(false);
    }
  };

  const doGateIn = async () => {
    setGating(true);
    try {
      const resp = await apiPost(ENDPOINTS.vcuTankerTrack, {
        rtype: 'gatein_action',
        employee_id: loginUserId,
        plant_code: plantCode,
        tanker_no: selected,
      });
      const ok = resp && String(resp.statusCode) === '200';
      if (ok) {
        const gated = selected;
        setTankers(prev => prev.filter(t => t !== gated));
        clearSelection();
      }
      Alert.alert(ok ? 'Success' : 'Gate In', (resp && resp.message) || 'Done.');
    } catch (e) {
      if (!(e && e.sessionExpired)) Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
    } finally {
      setGating(false);
    }
  };

  const gateIn = () => {
    if (!selected) return Alert.alert('Select Tanker', 'Please select a tanker first.');
    Alert.alert(
      'Gate In Entry',
      `Gate in tanker ${selected}?\n\nThis action cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Gate In', style: 'destructive', onPress: doGateIn },
      ],
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* ---------- Select tanker ---------- */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Select Tanker</Text>

        {listLoading ? (
          <View style={styles.resolvingRow}>
            <ActivityIndicator size="small" color={COLORS.primaryRed} />
            <Text style={styles.resolvingText}>Loading tankers…</Text>
          </View>
        ) : (
          <>
            <Text style={styles.label}>Tanker Number <Text style={styles.req}>*</Text></Text>
            <SelectField
              data={tankers.map(t => ({ value: t, label: t }))}
              value={selected}
              placeholder={tankers.length ? 'Search or select tanker' : 'No tankers available'}
              title="Select Tanker"
              searchPlaceholder="Search tanker number…"
              search
              onChange={item => onSelectTanker(item ? item.value : '')}
            />
            {listError ? (
              <TouchableOpacity onPress={() => loadList(loginUserId, plantCode)} activeOpacity={0.8}>
                <Text style={styles.errorRetry}>{listError}  ·  Tap to retry</Text>
              </TouchableOpacity>
            ) : !tankers.length ? (
              <TouchableOpacity onPress={() => loadList(loginUserId, plantCode)} activeOpacity={0.8}>
                <Text style={styles.hint}>No tankers are due in at your plant.  ·  Tap to refresh</Text>
              </TouchableOpacity>
            ) : null}
          </>
        )}
      </View>

      {/* ---------- Detail / empty state ---------- */}
      {selected ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Tanker Details</Text>
          {detailLoading ? (
            <View style={styles.resolvingRow}>
              <ActivityIndicator size="small" color={COLORS.primaryRed} />
              <Text style={styles.resolvingText}>Loading details…</Text>
            </View>
          ) : detail ? (
            <>
              {INFO_FIELDS.map((f, i) => (
                <View key={f.key} style={[styles.infoRow, i === INFO_FIELDS.length - 1 && styles.infoRowLast]}>
                  <Text style={styles.infoLabel}>{f.label}</Text>
                  <Text style={styles.infoValue}>{String(detail[f.key] == null || detail[f.key] === '' ? '—' : detail[f.key])}</Text>
                </View>
              ))}

              <TouchableOpacity
                style={[styles.button, gating && { opacity: 0.6 }]}
                onPress={gateIn}
                disabled={gating}
                activeOpacity={0.85}
              >
                {gating ? (
                  <View style={styles.btnBusyRow}>
                    <ActivityIndicator color="#FFF" />
                    <Text style={styles.btnBusyText}>Processing…</Text>
                  </View>
                ) : (
                  <Text style={styles.buttonText}>Gate In Entry</Text>
                )}
              </TouchableOpacity>
            </>
          ) : null}
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.emptyState}>Select a tanker above to view gate-in details.</Text>
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F6F7F9' },
  content: { padding: 16, paddingBottom: 40 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: COLORS.line,
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 12,
  },
  label: { fontWeight: '600', color: COLORS.darkText, marginBottom: 8, fontSize: 14 },
  req: { color: COLORS.primaryRed, fontWeight: '800' },
  hint: { marginTop: 10, color: COLORS.muted, fontSize: 12.5 },
  errorRetry: { marginTop: 10, color: COLORS.primaryRed, fontSize: 12.5, fontWeight: '600' },

  resolvingRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
  resolvingText: { marginLeft: 8, color: COLORS.muted, fontSize: 14 },

  // Compact read-only detail rows
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: COLORS.line },
  infoRowLast: { borderBottomWidth: 0 },
  infoLabel: { color: COLORS.darkText, fontWeight: '700', fontSize: 13, marginRight: 12 },
  infoValue: { color: COLORS.mediumText, fontSize: 13.5, fontWeight: '600', flex: 1, textAlign: 'right' },

  emptyState: { color: COLORS.muted, fontSize: 13.5, fontStyle: 'italic', textAlign: 'center', paddingVertical: 14 },

  button: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 22,
  },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },
});

export default EmptyTankerGateInScreen;
