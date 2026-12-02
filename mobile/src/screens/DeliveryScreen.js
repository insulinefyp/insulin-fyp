import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

import {
  DELIVERY_HISTORY_KEY,
  useAbortDelivery,
  useDeliveryHistory,
  useDeliveryStatus,
  useRequestDelivery,
} from '../hooks/useDelivery';
import {
  BLOCKER_TEXT,
  STATUS_STYLE,
  parseUnits,
  presetDoses,
  validateDose,
} from '../utils/deliveryDisplay';
import { formatDateTime } from '../utils/format';

function Blocker({ code }) {
  const text = BLOCKER_TEXT[code] || { title: code, detail: '' };
  return (
    <View style={styles.blocker}>
      <Text style={styles.blockerTitle}>{text.title}</Text>
      <Text style={styles.blockerDetail}>{text.detail}</Text>
    </View>
  );
}

function ActiveDelivery({ device, onAbort, aborting }) {
  const requested = device.requestedUnits ?? 0;
  const delivered = device.deliveredUnits ?? 0;
  const pct = requested > 0 ? Math.min(100, (delivered / requested) * 100) : 0;

  return (
    <View style={styles.active}>
      <Text style={styles.activeTitle}>Delivering</Text>
      <Text style={styles.activeAmount}>
        {delivered.toFixed(2)} <Text style={styles.activeOf}>of {requested.toFixed(2)} U</Text>
      </Text>

      <View style={styles.track}>
        <View style={[styles.fill, { width: `${pct}%` }]} />
      </View>

      <TouchableOpacity
        style={styles.abort}
        onPress={onAbort}
        disabled={aborting}
      >
        <Text style={styles.abortText}>
          {aborting ? 'Stopping…' : 'Stop delivery'}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

function RecentItem({ item }) {
  const style = STATUS_STYLE[item.status] || STATUS_STYLE.pending;

  return (
    <View style={styles.recent}>
      <View style={styles.recentLeft}>
        <Text style={styles.recentUnits}>
          {item.deliveredUnits !== null
            ? item.deliveredUnits.toFixed(2)
            : item.requestedUnits.toFixed(2)}{' '}
          U
        </Text>
        <Text style={styles.recentTime}>{formatDateTime(item.requestedAt)}</Text>
      </View>
      <View style={[styles.statusBadge, { backgroundColor: style.bg }]}>
        <Text style={[styles.statusText, { color: style.color }]}>
          {style.label}
        </Text>
      </View>
    </View>
  );
}

export default function DeliveryScreen({ navigation }) {
  const status = useDeliveryStatus();
  const history = useDeliveryHistory(5);
  const request = useRequestDelivery();
  const abort = useAbortDelivery();
  const queryClient = useQueryClient();

  const [dose, setDose] = useState('');
  const [error, setError] = useState(null);

  const isRunning = status.data?.device?.state === 'running';
  const wasRunning = useRef(false);

  // The backend reconciles a finished delivery from its own poll, so the
  // history is refreshed once the device reports it has stopped.
  useEffect(() => {
    if (wasRunning.current && !isRunning) {
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: DELIVERY_HISTORY_KEY });
      }, 1500);
    }
    wasRunning.current = isRunning;
  }, [isRunning, queryClient]);

  if (status.isPending) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  if (!status.data) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Cannot reach the server.</Text>
        <TouchableOpacity style={styles.retry} onPress={() => status.refetch()}>
          <Text style={styles.retryText}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const d = status.data;
  const units = parseUnits(dose);
  const maxBolus = d.maxBolusUnits ?? 0;
  const remaining = d.remainingToday ?? 0;
  const busy = request.isPending || abort.isPending;

  function send(payload) {
    setError(null);
    request.mutate(payload, {
      onSuccess: () => setDose(''),
      onError: (err) =>
        setError(
          err.code === 'NETWORK' || err.code === 'TIMEOUT'
            ? 'Cannot reach the server. Nothing was sent.'
            : err.message
        ),
    });
  }

  function handleDeliver() {
    const problem = validateDose(units, maxBolus, remaining);
    if (problem) {
      setError(problem);
      return;
    }

    const needsAck = d.requiresTemperatureAcknowledgement;
    const temp = d.temperature;

    // The dialog states what the system checked, so the validation is
    // visible rather than implied. This is the explicit human confirmation
    // the safety architecture requires before anything actuates.
    const lines = [
      `Dose: ${units.toFixed(2)} U`,
      `Glucose now: ${d.glucose.valueMgdl} mg/dL`,
      `Remaining in 24 h after this: ${(remaining - units).toFixed(2)} U`,
    ];

    if (needsAck) {
      Alert.alert(
        'Cartridge temperature is critical',
        `${temp.celsius} °C — the insulin may be degraded.\n\n` +
          lines.join('\n'),
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Deliver anyway',
            style: 'destructive',
            onPress: () =>
              send({ units, acknowledgeTemperature: true }),
          },
        ]
      );
      return;
    }

    Alert.alert('Confirm delivery', lines.join('\n'), [
      { text: 'Cancel', style: 'cancel' },
      { text: `Deliver ${units.toFixed(2)} U`, onPress: () => send({ units }) },
    ]);
  }

  function handleAbort() {
    Alert.alert('Stop delivery', 'The partial amount already delivered will be recorded.', [
      { text: 'Keep going', style: 'cancel' },
      {
        text: 'Stop now',
        style: 'destructive',
        onPress: () => abort.mutate(),
      },
    ]);
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={status.isRefetching}
            onRefresh={() => {
              status.refetch();
              history.refetch();
            }}
          />
        }
      >
        {isRunning ? (
          <ActiveDelivery
            device={status.data.device.state === 'running' ? deviceProgress(d) : {}}
            onAbort={handleAbort}
            aborting={abort.isPending}
          />
        ) : null}

        {d.blockers.map((code) => (
          <Blocker key={code} code={code} />
        ))}

        {d.canDeliver && !isRunning ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>New delivery</Text>

            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            <View style={styles.inputRow}>
              <TextInput
                style={styles.input}
                value={dose}
                onChangeText={(v) => {
                  setDose(v.replace(/[^\d.,]/g, ''));
                  setError(null);
                }}
                keyboardType="decimal-pad"
                placeholder="0.00"
                placeholderTextColor="#bbb"
                editable={!busy}
              />
              <Text style={styles.inputUnit}>U</Text>
            </View>

            <View style={styles.presetRow}>
              {presetDoses(maxBolus).map((p) => (
                <TouchableOpacity
                  key={p}
                  style={styles.preset}
                  onPress={() => {
                    setDose(String(p));
                    setError(null);
                  }}
                  disabled={busy}
                >
                  <Text style={styles.presetText}>{p} U</Text>
                </TouchableOpacity>
              ))}
            </View>

            <View style={styles.limitRow}>
              <Limit label="Max single" value={`${maxBolus} U`} />
              <Limit label="Used in 24 h" value={`${d.deliveredLast24h} U`} />
              <Limit label="Remaining" value={`${remaining} U`} />
            </View>

            <TouchableOpacity
              style={[styles.button, busy && styles.buttonDisabled]}
              onPress={handleDeliver}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.buttonText}>Review and deliver</Text>
              )}
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Recent</Text>
            <TouchableOpacity
              onPress={() => navigation.navigate('DeliveryHistory')}
              hitSlop={10}
            >
              <Text style={styles.link}>All records</Text>
            </TouchableOpacity>
          </View>

          {history.isPending ? (
            <ActivityIndicator />
          ) : history.data?.records?.length ? (
            history.data.records.map((r) => <RecentItem key={r.id} item={r} />)
          ) : (
            <Text style={styles.muted}>No deliveries yet.</Text>
          )}
        </View>

        <Text style={styles.disclaimer}>
          Research prototype. This rig pumps water into a beaker. Every dose is
          checked against your treatment parameters by the server and again by
          the device before anything moves.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// The device block in the status response carries live progress during a
// delivery; this pulls out just what the progress view needs.
function deviceProgress(d) {
  return {
    requestedUnits: d.device?.requestedUnits ?? d.device?.requested ?? 0,
    deliveredUnits: d.device?.deliveredUnits ?? 0,
  };
}

function Limit({ label, value }) {
  return (
    <View style={styles.limit}>
      <Text style={styles.limitValue}>{value}</Text>
      <Text style={styles.limitLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#fff' },
  container: { padding: 16, gap: 14, paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },

  card: {
    borderWidth: 1,
    borderColor: '#e5e5e5',
    borderRadius: 12,
    padding: 14,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#111' },
  link: { fontSize: 13, color: '#1b5fbf', fontWeight: '500' },

  blocker: {
    backgroundColor: '#fff4e5',
    borderWidth: 1,
    borderColor: '#f0c27a',
    borderRadius: 10,
    padding: 14,
    gap: 4,
  },
  blockerTitle: { fontSize: 14, fontWeight: '700', color: '#8a5300' },
  blockerDetail: { fontSize: 12, color: '#6b4200', lineHeight: 17 },

  active: {
    backgroundColor: '#f3e8fd',
    borderWidth: 1,
    borderColor: '#c9a3e8',
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  activeTitle: { fontSize: 13, fontWeight: '700', color: '#6b2fa0' },
  activeAmount: { fontSize: 30, fontWeight: '700', color: '#6b2fa0' },
  activeOf: { fontSize: 15, fontWeight: '400', color: '#8a5fb0' },
  track: {
    height: 6,
    backgroundColor: '#e0cdf2',
    borderRadius: 3,
    overflow: 'hidden',
  },
  fill: { height: 6, backgroundColor: '#6b2fa0' },
  abort: {
    borderWidth: 1,
    borderColor: '#b3261e',
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 4,
  },
  abortText: { color: '#b3261e', fontSize: 14, fontWeight: '600' },

  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 28,
    fontWeight: '600',
    color: '#111',
  },
  inputUnit: { fontSize: 18, color: '#666' },

  presetRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  preset: {
    flexGrow: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingVertical: 9,
    alignItems: 'center',
  },
  presetText: { fontSize: 13, color: '#444', fontWeight: '500' },

  limitRow: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#f0f0f0',
    paddingTop: 10,
  },
  limit: { flex: 1, alignItems: 'center' },
  limitValue: { fontSize: 15, fontWeight: '700', color: '#111' },
  limitLabel: { fontSize: 11, color: '#888' },

  button: {
    backgroundColor: '#1b5fbf',
    paddingVertical: 15,
    borderRadius: 10,
    alignItems: 'center',
    minHeight: 50,
    justifyContent: 'center',
  },
  buttonDisabled: { backgroundColor: '#b8c9e3' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },

  errorBox: { backgroundColor: '#fdecea', borderRadius: 8, padding: 12 },
  errorText: { color: '#b3261e', fontSize: 13, lineHeight: 18 },

  recent: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#f2f2f2',
  },
  recentLeft: { gap: 2 },
  recentUnits: { fontSize: 15, fontWeight: '600', color: '#111' },
  recentTime: { fontSize: 11, color: '#888' },
  statusBadge: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 },
  statusText: { fontSize: 11, fontWeight: '700' },

  muted: { fontSize: 13, color: '#888' },
  retry: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: '#e8e8e8',
  },
  retryText: { fontSize: 14, fontWeight: '500' },
  disclaimer: {
    fontSize: 11,
    color: '#999',
    lineHeight: 16,
    paddingHorizontal: 4,
  },
});
