import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Image,
  Modal,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { apiPost } from '../services/api';
import { getItem, KEYS } from '../services/storage';
import { getDeviceId } from '../services/device';
import {
  ensureLocationPermission,
  getPositionForSubmission,
  describeLocationError,
  openLocationSettings,
  LOC_ERR,
} from '../services/location';
import { getConfig } from '../services/remoteConfig';
import { COLORS } from '../theme';
import QrScanner from '../components/QrScanner';
import ScannerBoundary from '../components/ScannerBoundary';
import { ENDPOINTS } from '../config';
import { MSG } from '../constants/messages';

const keepDigitsOnly = value => (value || '').replace(/[^0-9]/g, '');

// Current-meetings list is paginated — this many rows per page.
const PAGE_SIZE = 5;

// Endpoints live in src/config.js. Expected responses:
//   employeeName       -> { status: 'success', name: 'Full Name' }
//   meetingAttendance  -> { statusCode, message }
//   meetingPresentList -> { status: 'success', meetings: [...] }
const NAME_LOOKUP_ENDPOINT = ENDPOINTS.employeeName;
const ATTENDANCE_URL = ENDPOINTS.meetingAttendance;
const PRESENT_LIST_URL = ENDPOINTS.meetingPresentList;
const MEETING_LIST_URL = ENDPOINTS.meetingList;

const QR_ICON = require('../assets/qr_scan.png');

const MeetingAttendanceScreen = () => {
  const [employeeId, setEmployeeId] = useState('');
  const [employeeName, setEmployeeName] = useState('');
  // nameStatus: 'idle' | 'loading' | 'found' | 'notfound' | 'error'
  const [nameStatus, setNameStatus] = useState('idle');
  const [meetingCode, setMeetingCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [presentList, setPresentList] = useState([]);
  const [isPresentLoading, setIsPresentLoading] = useState(false);
  // Live list of meetings currently open for attendance (auto-refreshed).
  const [currentMeetings, setCurrentMeetings] = useState([]);
  const [isMeetingsLoading, setIsMeetingsLoading] = useState(false);
  // Which meeting was picked from the live list (to highlight its row).
  const [selectedMeetingNo, setSelectedMeetingNo] = useState(null);
  // Which meeting SYSTEM the picked meeting belongs to (1 current / 2 second).
  // Sent on submit so the server stores attendance in the right table. Null
  // whenever the code was typed/scanned instead of picked -> defaults to 1.
  const [selectedFlag, setSelectedFlag] = useState(null);
  // Current page of the live meeting list (0-based) and the meeting whose full
  // details are shown in the popup (null = closed).
  const [page, setPage] = useState(0);
  const [detailsMeeting, setDetailsMeeting] = useState(null);
  // The app-logged-in user's ID. The present list is ALWAYS for this user,
  // regardless of what Employee ID is typed above (which may be someone else).
  const [loginUserId, setLoginUserId] = useState('');

  // A meeting QR code was scanned. Meeting QR codes are STRICTLY numeric, so
  // the value is validated as a whole rather than silently stripped: a QR
  // containing any letter/symbol (someone scanned the wrong code — a URL, a
  // product barcode, a location QR) is rejected with a clear alert and the
  // Meeting Code field is left empty. Previously keepDigitsOnly() would
  // quietly extract the digits from such a scan (e.g. "ABC123" -> "123"),
  // planting a wrong-but-plausible code in the field.
  const onQrScanned = scannedValue => {
    setIsScannerOpen(false);
    const raw = String(scannedValue || '').trim();
    if (!raw || !/^[0-9]+$/.test(raw)) {
      setMeetingCode('');
      Alert.alert(
        'Invalid Meeting QR Code',
        'This QR code is not a meeting code. Please scan the correct meeting QR code.',
      );
      return;
    }
    // A scanned code is not a table pick -> clear the selection/flag so submit
    // defaults to system 1 (the server re-checks the code to be safe).
    setSelectedMeetingNo(null);
    setSelectedFlag(null);
    setMeetingCode(raw);
  };

  // Look up the employee name for a given 8-digit id.
  const fetchEmployeeName = useCallback(async id => {
    setNameStatus('loading');
    setEmployeeName('');
    try {
      const response = await apiPost(NAME_LOOKUP_ENDPOINT, { emp_id: id });
      if (response && response.status === 'success' && response.name) {
        setEmployeeName(response.name);
        setNameStatus('found');
      } else {
        setNameStatus('notfound');
      }
    } catch (error) {
      setNameStatus('error');
    }
  }, []);

  // Load today's meetings this employee is marked present for.
  const fetchPresentList = useCallback(async id => {
    if (!id) return;
    setIsPresentLoading(true);
    try {
      const response = await apiPost(PRESENT_LIST_URL, { employee_id: id });
      if (response && response.status === 'success' && Array.isArray(response.meetings)) {
        setPresentList(response.meetings);
      } else {
        setPresentList([]);
      }
    } catch (error) {
      setPresentList([]);
    } finally {
      setIsPresentLoading(false);
    }
  }, []);

  // Load today's LIVE meetings (open for attendance right now). Not tied to any
  // employee — the token + device already identify the caller — so no id is
  // sent. A transient failure keeps whatever is already shown (no blanking).
  const fetchCurrentMeetings = useCallback(async () => {
    setIsMeetingsLoading(true);
    try {
      const response = await apiPost(MEETING_LIST_URL, {});
      if (
        response &&
        response.status === 'success' &&
        Array.isArray(response.meetings)
      ) {
        setCurrentMeetings(response.meetings);
      } else {
        setCurrentMeetings([]);
      }
    } catch (error) {
      // Keep the current rows on a transient failure.
    } finally {
      setIsMeetingsLoading(false);
    }
  }, []);

  // Tick a meeting in the live list. Single-select: ticking one unticks any
  // other (its code replaces the field). Ticking the already-ticked row unticks
  // it and clears the field. Code is kept digits-only, like the manual/scan input.
  const toggleMeeting = item => {
    const already =
      selectedMeetingNo != null && item.meeting_no === selectedMeetingNo;
    if (already) {
      setSelectedMeetingNo(null);
      setSelectedFlag(null);
      setMeetingCode('');
      return;
    }
    const code = keepDigitsOnly(String(item.meeting_code || ''));
    if (!code) return;
    setSelectedMeetingNo(item.meeting_no);
    // Remember which system this meeting belongs to (default 1 if absent).
    setSelectedFlag(Number(item.flag) === 2 ? 2 : 1);
    setMeetingCode(code);
  };

  // Pre-fill the logged-in employee's ID, auto-load their name and present list.
  useEffect(() => {
    let isMounted = true;
    (async () => {
      const storedId = keepDigitsOnly((await getItem(KEYS.userId)) || '').slice(0, 8);
      if (isMounted && storedId.length === 8) {
        setLoginUserId(storedId); // present list is locked to this logged-in user
        setEmployeeId(storedId);
        fetchEmployeeName(storedId);
        fetchPresentList(storedId);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [fetchEmployeeName, fetchPresentList]);

  // Live meeting list: load on mount, then refresh every 60 seconds while the
  // screen is open. The interval is cleared on unmount so it never leaks.
  useEffect(() => {
    fetchCurrentMeetings();
    const timer = setInterval(fetchCurrentMeetings, 60000);
    return () => clearInterval(timer);
  }, [fetchCurrentMeetings]);

  // Pagination (5 per page). Keep the current page valid when the auto-refresh
  // grows or shrinks the list (e.g. meetings dropping out of the window).
  const totalPages = Math.max(1, Math.ceil(currentMeetings.length / PAGE_SIZE));
  useEffect(() => {
    if (page > totalPages - 1) setPage(totalPages - 1);
  }, [page, totalPages]);
  const pageItems = currentMeetings.slice(
    page * PAGE_SIZE,
    page * PAGE_SIZE + PAGE_SIZE,
  );

  const onEmployeeIdChange = text => {
    const digits = keepDigitsOnly(text).slice(0, 8);
    setEmployeeId(digits);
    if (digits.length === 8) {
      fetchEmployeeName(digits);
    } else {
      setEmployeeName('');
      setNameStatus('idle');
    }
  };

  const submitAttendance = async () => {
    if (employeeId.length !== 8) {
      return Alert.alert('Invalid', 'Employee ID must be exactly 8 digits.');
    }
    if (nameStatus !== 'found') {
      return Alert.alert('Invalid', 'Enter a valid Employee ID so the name loads.');
    }
    if (!meetingCode) {
      return Alert.alert('Invalid', 'Enter the Meeting Code.');
    }

    // 1) Permission — checked BEFORE the submitting state is set. The OS
    //    permission dialog promise can be dropped if the Activity is recreated
    //    while it is showing (rotation/low memory); if that happened after
    //    setIsSubmitting(true), the finally below would never run and the
    //    Submit button would be stuck on a spinner forever. In this order, a
    //    lost dialog simply leaves the button enabled to tap again.
    //    `precise` matters as much as `granted`: an Android user who picked
    //    "Approximate" gets coordinates fuzzed to ~1-3km, which cannot confirm
    //    meeting presence.
    const { granted, precise } = await ensureLocationPermission();
    if (!granted || !precise) {
      const info = describeLocationError({
        reason: granted
          ? LOC_ERR.PERMISSION_APPROXIMATE
          : LOC_ERR.PERMISSION_DENIED,
      });
      return Alert.alert(info.title, info.message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Settings', onPress: openLocationSettings },
      ]);
    }

    setIsSubmitting(true);
    try {
      // 2) A submission-grade fix: fresh (never cached), GPS-first, accuracy
      //    checked, and rejected outright if a mock-location app supplied it.
      let position;
      try {
        position = await getPositionForSubmission({
          // Same posture as QR Visit: the meeting code is the primary proof of
          // participation, so a weak indoor fix must not block the submission.
          // The strict target is tried first (a good fix wins immediately);
          // when the window expires, the best real fix within the cap is
          // accepted — still mock-rejected, accuracy still honest in the fix.
          // Cap of 0 (server-set) disables best-effort -> fully strict.
          timeout: 12000,
          accuracyLimit: getConfig().meetingAccuracyM,
          bestEffort: getConfig().meetingBestEffortCapM > 0,
          bestEffortCap: getConfig().meetingBestEffortCapM,
        });
      } catch (e) {
        setIsSubmitting(false);
        const info = describeLocationError(e);
        return Alert.alert(
          info.title,
          info.message,
          info.canOpenSettings
            ? [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Open Settings', onPress: openLocationSettings },
              ]
            : undefined,
        );
      }

      const deviceId = await getDeviceId();

      const response = await apiPost(ATTENDANCE_URL, {
        // employee_id must be the LOGGED-IN user — it is the identity the
        // server's token guard validates (the token is bound to this user +
        // device). Sending the entered id here made the guard reject any
        // attendance marked for a COLLEAGUE as "session expired".
        employee_id: loginUserId,
        // The employee whose attendance is actually being marked (may be the
        // logged-in user, or a colleague). The backend records the visit
        // against this id and logs employee_id above as who submitted it.
        attendance_emp_id: employeeId,
        meeting_code: meetingCode,
        // Which meeting system to store this attendance in. Comes from the
        // picked meeting's flag; a typed/scanned code has no flag -> 1 (current).
        flag: selectedFlag != null ? selectedFlag : 1,
        device_id: deviceId,
        latitude: position.lat,
        longitude: position.long,
      });

      const isSuccess = response && String(response.statusCode) === '200';
      Alert.alert(
        isSuccess ? 'Success' : 'Attendance',
        (response && response.message) || 'Done.',
      );
      if (isSuccess) {
        setMeetingCode('');
        setSelectedMeetingNo(null);
        setSelectedFlag(null);
        // Refresh the table for the LOGGED-IN user only, never the entered ID.
        fetchPresentList(loginUserId);
      }
    } catch (error) {
      if (!(error && error.sessionExpired)) {
        Alert.alert(MSG.NETWORK.title, MSG.NETWORK.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderEmployeeName = () => {
    if (nameStatus === 'loading') {
      return (
        <View style={styles.nameRow}>
          <ActivityIndicator size="small" color={COLORS.primaryRed} />
          <Text style={styles.nameFetching}>Fetching name…</Text>
        </View>
      );
    }
    if (nameStatus === 'found') {
      return <Text style={styles.nameFound}>{employeeName}</Text>;
    }
    if (nameStatus === 'notfound') {
      return <Text style={styles.nameError}>No employee found for this ID</Text>;
    }
    if (nameStatus === 'error') {
      return <Text style={styles.nameError}>Couldn't fetch name. Check connection.</Text>;
    }
    return <Text style={styles.namePlaceholder}>Auto-filled from Employee ID</Text>;
  };

  return (
    // Standard app background: a soft red-to-white gradient (same as DIL Entry),
    // with the scroll area transparent so the gradient shows through.
    <LinearGradient colors={['#FFEEEE', '#FFFFFF', '#FFFFFF']} style={{ flex: 1 }}>
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* Live meeting list — pick a meeting to auto-fill its code.
            Refreshes from the backend every minute. */}
        <View style={styles.card}>
          <View style={styles.meetingsHeaderRow}>
            <Text style={styles.tableTitle}>Current Meetings</Text>
            <View style={styles.refreshWrap}>
              {isMeetingsLoading && (
                <ActivityIndicator
                  size="small"
                  color={COLORS.primaryRed}
                  style={styles.refreshSpinner}
                />
              )}
              <TouchableOpacity
                onPress={fetchCurrentMeetings}
                disabled={isMeetingsLoading}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="Refresh meeting list"
              >
                <Text style={styles.refreshLink}>↻ Refresh</Text>
              </TouchableOpacity>
            </View>
          </View>
          <Text style={styles.tableSubtitle}>
            Tap Select to fill the Meeting Code. Auto-refreshes every minute.
          </Text>

          {currentMeetings.length === 0 ? (
            <Text style={styles.tableEmpty}>No meetings open right now.</Text>
          ) : (
            <>
              <View style={styles.table}>
                <View style={[styles.tableRow, styles.tableHeaderRow]}>
                  <Text style={[styles.tableCell, styles.tableHeaderText, styles.colSelect]}>
                    Select
                  </Text>
                  <Text style={[styles.tableCell, styles.tableHeaderText, styles.colCode]}>
                    Code
                  </Text>
                  <Text style={[styles.tableCell, styles.tableHeaderText, styles.colMdesc]}>
                    Description
                  </Text>
                  <Text style={[styles.tableCell, styles.tableHeaderText, styles.colLoc]}>
                    Location
                  </Text>
                  <Text style={[styles.tableCell, styles.tableHeaderText, styles.colDt]}>
                    Date-Time
                  </Text>
                </View>
                {pageItems.map((item, index) => {
                  const selected =
                    selectedMeetingNo != null &&
                    item.meeting_no === selectedMeetingNo;
                  return (
                    <View
                      key={String(item.meeting_no != null ? item.meeting_no : index)}
                      style={[
                        styles.tableRow,
                        index % 2 === 1 && styles.rowAlt,
                        selected && styles.rowSelected,
                      ]}
                    >
                      <View style={[styles.tableCell, styles.colSelect, styles.selectCellWrap]}>
                        <TouchableOpacity
                          onPress={() => toggleMeeting(item)}
                          activeOpacity={0.7}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: selected }}
                          accessibilityLabel={`Select meeting ${item.meeting_code}`}
                        >
                          <View
                            style={[styles.checkbox, selected && styles.checkboxChecked]}
                          >
                            {selected && <Text style={styles.checkboxTick}>✓</Text>}
                          </View>
                        </TouchableOpacity>
                      </View>
                      <Text style={[styles.tableCell, styles.colCode]} numberOfLines={1}>
                        {item.meeting_code}
                      </Text>
                      {/* Tap Description or Location to view the full details. */}
                      <TouchableOpacity
                        style={[styles.tableCell, styles.colMdesc, styles.detailCell]}
                        onPress={() => setDetailsMeeting(item)}
                        activeOpacity={0.6}
                        accessibilityRole="button"
                        accessibilityLabel="View full meeting details"
                      >
                        <Text
                          style={styles.detailText}
                          numberOfLines={2}
                          ellipsizeMode="tail"
                        >
                          {item.meeting_desc}
                        </Text>
                        <Text style={styles.detailIcon}>ⓘ</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.tableCell, styles.colLoc, styles.detailCell]}
                        onPress={() => setDetailsMeeting(item)}
                        activeOpacity={0.6}
                        accessibilityRole="button"
                        accessibilityLabel="View full meeting details"
                      >
                        <Text
                          style={styles.detailText}
                          numberOfLines={2}
                          ellipsizeMode="tail"
                        >
                          {item.meeting_location}
                        </Text>
                        <Text style={styles.detailIcon}>ⓘ</Text>
                      </TouchableOpacity>
                      <Text style={[styles.tableCell, styles.colDt]} numberOfLines={2}>
                        {item.meeting_time}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {currentMeetings.length > PAGE_SIZE && (
                <View style={styles.pager}>
                  <TouchableOpacity
                    style={[styles.pagerBtn, page === 0 && styles.pagerBtnDisabled]}
                    onPress={() => setPage(p => Math.max(0, p - 1))}
                    disabled={page === 0}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[
                        styles.pagerBtnText,
                        page === 0 && styles.pagerBtnTextDisabled,
                      ]}
                    >
                      ‹ Prev
                    </Text>
                  </TouchableOpacity>
                  <Text style={styles.pagerInfo}>
                    Page {page + 1} of {totalPages}
                  </Text>
                  <TouchableOpacity
                    style={[
                      styles.pagerBtn,
                      page >= totalPages - 1 && styles.pagerBtnDisabled,
                    ]}
                    onPress={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={page >= totalPages - 1}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[
                        styles.pagerBtnText,
                        page >= totalPages - 1 && styles.pagerBtnTextDisabled,
                      ]}
                    >
                      Next ›
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </>
          )}

          <View style={styles.sectionDivider} />

          {/* Employee ID */}
          <Text style={styles.label}>Employee ID</Text>
          <TextInput
            style={styles.input}
            value={employeeId}
            onChangeText={onEmployeeIdChange}
            keyboardType="number-pad"
            maxLength={8}
            placeholder="Enter 8-digit Employee ID"
            placeholderTextColor="#9AA0AA"
            returnKeyType="done"
          />
          <Text style={styles.hint}>{employeeId.length}/8 digits</Text>

          {/* Employee Name (read-only, auto-filled) */}
          <Text style={styles.label}>Employee Name</Text>
          <View style={[styles.input, styles.readonly]}>{renderEmployeeName()}</View>

          {/* Meeting Code (digits only) + QR scan */}
          <Text style={styles.label}>Meeting Code</Text>
          <View style={styles.codeRow}>
            <TextInput
              style={[styles.input, styles.codeInput]}
              value={meetingCode}
              onChangeText={text => {
                // Typing a code by hand clears the table selection/flag so the
                // submit defaults to system 1 (server re-verifies the code).
                setSelectedMeetingNo(null);
                setSelectedFlag(null);
                setMeetingCode(keepDigitsOnly(text));
              }}
              keyboardType="number-pad"
              placeholder="Enter meeting code"
              placeholderTextColor="#9AA0AA"
              returnKeyType="done"
            />
            <TouchableOpacity
              style={styles.scanBtn}
              onPress={() => setIsScannerOpen(true)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Scan QR code"
            >
              <Image source={QR_ICON} style={styles.qrImg} />
              <Text style={styles.scanBtnText}>Scan</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[styles.button, isSubmitting && { opacity: 0.6 }]}
            onPress={submitAttendance}
            disabled={isSubmitting}
            activeOpacity={0.85}
          >
            {isSubmitting ? (
              <View style={styles.btnBusyRow}>
                <ActivityIndicator color="#FFF" />
                <Text style={styles.btnBusyText}>Getting your location…</Text>
              </View>
            ) : (
              <Text style={styles.buttonText}>Submit</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Today's present meetings */}
        <View style={styles.tableCard}>
          <Text style={styles.tableTitle}>Today's Meetings Present</Text>
          {!!loginUserId && (
            <Text style={styles.tableSubtitle}>Employee No: {loginUserId}</Text>
          )}

          {isPresentLoading ? (
            <ActivityIndicator color={COLORS.primaryRed} style={{ marginVertical: 18 }} />
          ) : presentList.length === 0 ? (
            <Text style={styles.tableEmpty}>No present meetings today.</Text>
          ) : (
            <View style={styles.table}>
              <View style={[styles.tableRow, styles.tableHeaderRow]}>
                <Text style={[styles.tableCell, styles.tableHeaderText, styles.colDesc]}>
                  Meeting
                </Text>
                <Text style={[styles.tableCell, styles.tableHeaderText, styles.colTime]}>
                  Meeting Time
                </Text>
                <Text style={[styles.tableCell, styles.tableHeaderText, styles.colTime]}>
                  Present Time
                </Text>
              </View>
              {presentList.map((item, index) => (
                <View key={index} style={styles.tableRow}>
                  <Text style={[styles.tableCell, styles.colDesc]}>
                    {item.meeting_desc}
                  </Text>
                  <Text style={[styles.tableCell, styles.colTime]}>
                    {item.meeting_datetime}
                  </Text>
                  <Text style={[styles.tableCell, styles.colTime]}>
                    {item.present_time}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>

      {/* Full meeting details popup (opened from a Description / Location cell). */}
      <Modal
        visible={!!detailsMeeting}
        transparent
        animationType="fade"
        onRequestClose={() => setDetailsMeeting(null)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setDetailsMeeting(null)}
        >
          <TouchableOpacity activeOpacity={1} style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Meeting Details</Text>
            {detailsMeeting && (
              <>
                <View style={styles.modalRow}>
                  <Text style={styles.modalLabel}>Meeting Code</Text>
                  <Text style={styles.modalValue}>{detailsMeeting.meeting_code}</Text>
                </View>
                <View style={styles.modalRow}>
                  <Text style={styles.modalLabel}>Description</Text>
                  <Text style={styles.modalValue}>{detailsMeeting.meeting_desc}</Text>
                </View>
                <View style={styles.modalRow}>
                  <Text style={styles.modalLabel}>Location</Text>
                  <Text style={styles.modalValue}>{detailsMeeting.meeting_location}</Text>
                </View>
                <View style={styles.modalRow}>
                  <Text style={styles.modalLabel}>Date-Time</Text>
                  <Text style={styles.modalValue}>{detailsMeeting.meeting_time}</Text>
                </View>
              </>
            )}
            <TouchableOpacity
              style={styles.modalClose}
              onPress={() => setDetailsMeeting(null)}
              activeOpacity={0.85}
            >
              <Text style={styles.modalCloseText}>Close</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Mounted only while scanning; wrapped so a camera failure can't crash the app */}
      {isScannerOpen && (
        <ScannerBoundary
          onClose={() => setIsScannerOpen(false)}
          message="The QR scanner couldn't start on this device. Please enter the Meeting Code manually."
        >
          <QrScanner
            visible
            hint="Align the meeting QR code within the frame"
            onClose={() => setIsScannerOpen(false)}
            onScanned={onQrScanned}
            // Nothing detected within the scanner's 60s window. Close the
            // camera AND say why — a silent disappearance reads as a crash.
            onTimeout={() => {
              setIsScannerOpen(false);
              Alert.alert(MSG.SCAN_TIMEOUT.title, MSG.SCAN_TIMEOUT.message);
            }}
          />
        </ScannerBoundary>
      )}
    </KeyboardAvoidingView>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  // Transparent so the screen's red-to-white gradient shows through.
  container: { flex: 1, backgroundColor: 'transparent' },
  content: { padding: 16, paddingBottom: 40 },
  // Transparent card with a red-tinted border — the app-standard look (DIL Entry).
  card: {
    backgroundColor: 'transparent',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
  },
  // A thin rule separating the Current Meetings table from the entry form
  // inside the same card (so there is no gap between the two).
  sectionDivider: {
    height: 1,
    backgroundColor: 'rgba(227,0,27,0.18)',
    marginTop: 16,
    marginBottom: 2,
  },
  refreshWrap: { flexDirection: 'row', alignItems: 'center' },
  refreshSpinner: { marginRight: 8 },
  refreshLink: { color: COLORS.primaryRed, fontSize: 13, fontWeight: '800' },
  label: {
    fontWeight: '600',
    color: COLORS.darkText,
    marginTop: 14,
    marginBottom: 8,
    fontSize: 14,
  },
  input: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    fontSize: 15,
    color: COLORS.darkText,
    minHeight: 48,
    justifyContent: 'center',
  },
  hint: { fontSize: 11, color: COLORS.muted, marginTop: 6, marginLeft: 4 },
  readonly: { backgroundColor: '#F3F4F6' },
  codeRow: { flexDirection: 'row', alignItems: 'center' },
  codeInput: { flex: 1 },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.primaryRed,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 48,
    marginLeft: 10,
  },
  scanBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 7 },
  qrImg: { width: 19, height: 19, tintColor: '#FFFFFF' },
  nameRow: { flexDirection: 'row', alignItems: 'center' },
  nameFetching: { marginLeft: 10, color: COLORS.muted, fontSize: 15 },
  nameFound: { color: COLORS.darkText, fontSize: 15, fontWeight: '700' },
  nameError: { color: COLORS.primaryRed, fontSize: 14, fontWeight: '600' },
  namePlaceholder: { color: '#9AA0AA', fontSize: 15 },
  button: {
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 26,
  },
  buttonText: { color: '#FFFFFF', fontWeight: 'bold', fontSize: 15 },
  btnBusyRow: { flexDirection: 'row', alignItems: 'center' },
  btnBusyText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14, marginLeft: 10 },

  // Present-meetings table (same transparent, red-bordered card look)
  tableCard: {
    backgroundColor: 'transparent',
    borderRadius: 16,
    padding: 16,
    marginTop: 16,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
  },
  tableTitle: { fontSize: 15, fontWeight: '800', color: COLORS.darkText, marginBottom: 2 },
  tableSubtitle: { fontSize: 12, color: COLORS.muted, fontWeight: '600', marginBottom: 12 },
  // Mobile grid table: solid outer border + full cell grid lines (right+bottom
  // on each cell, top+left on the wrapper -> one crisp line everywhere). Cells
  // stretch to the row height so the vertical rules are unbroken. Shared by the
  // picker table and the present-meetings table below.
  table: {
    borderWidth: 1.5,
    borderColor: '#CF5560',
    borderRadius: 10,
    overflow: 'hidden',
  },
  tableRow: { flexDirection: 'row' },
  tableHeaderRow: { backgroundColor: 'rgba(227,0,27,0.14)' },
  tableHeaderText: {
    fontWeight: '800',
    color: COLORS.primaryRed,
    fontSize: 11,
    paddingVertical: 9,
  },
  tableCell: {
    fontSize: 11.5,
    lineHeight: 15,
    color: COLORS.darkText,
    paddingHorizontal: 6,
    paddingVertical: 7,
    textAlign: 'center',
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#EDB4BA',
  },
  rowAlt: { backgroundColor: 'rgba(227,0,27,0.045)' },
  colDesc: { flex: 1.5 },
  colTime: { flex: 1 },
  tableEmpty: {
    fontSize: 13,
    color: COLORS.muted,
    textAlign: 'center',
    paddingVertical: 18,
  },

  // Current-meetings (live picker) table
  meetingsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  colSelect: { width: 52, textAlign: 'center' },
  colCode: { flex: 1.1, textAlign: 'center' },
  colMdesc: { flex: 2.2 },
  colLoc: { flex: 1.7 },
  colDt: { flex: 1.5, textAlign: 'center' },
  rowSelected: { backgroundColor: 'rgba(227,0,27,0.16)' },
  selectCellWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
    paddingVertical: 7,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: COLORS.primaryRed,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: COLORS.primaryRed, borderColor: COLORS.primaryRed },
  checkboxTick: { color: '#FFFFFF', fontSize: 14, fontWeight: '900', lineHeight: 16 },

  // Tappable Description / Location cell: clamped text + a small info glyph that
  // signals "tap to view full details".
  detailCell: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  detailText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 15,
    color: COLORS.darkText,
    textAlign: 'center',
  },
  detailIcon: {
    fontSize: 12,
    color: COLORS.primaryRed,
    fontWeight: '800',
    marginLeft: 3,
    marginTop: 1,
  },

  // Pagination controls (5 meetings per page)
  pager: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingHorizontal: 2,
  },
  pagerBtn: {
    borderWidth: 1.2,
    borderColor: COLORS.primaryRed,
    backgroundColor: 'rgba(227,0,27,0.06)',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  pagerBtnDisabled: { borderColor: '#DCC6C8', backgroundColor: 'transparent' },
  pagerBtnText: { color: COLORS.primaryRed, fontWeight: '800', fontSize: 13 },
  pagerBtnTextDisabled: { color: '#BBABAD' },
  pagerInfo: { fontSize: 13, color: COLORS.mediumText, fontWeight: '700' },

  // Full-details popup
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1.5,
    borderColor: 'rgba(227,0,27,0.40)',
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: COLORS.primaryRed, marginBottom: 14 },
  modalRow: { marginBottom: 12 },
  modalLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  modalValue: { fontSize: 14.5, color: COLORS.darkText, fontWeight: '600', lineHeight: 20 },
  modalClose: {
    marginTop: 6,
    backgroundColor: COLORS.primaryRed,
    borderRadius: 50,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalCloseText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
});

export default MeetingAttendanceScreen;
