import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useDeliveryHistory } from '../../hooks/useDelivery';
import { STATUS_STYLE } from '../../utils/deliveryDisplay';
import { formatDateTime } from '../../utils/format';

function Record({ item }) {
  const style = STATUS_STYLE[item.status] || STATUS_STYLE.pending;
  const shortfall =
    item.status === 'partial' &&
    item.deliveredUnits !== null &&
    item.deliveredUnits < item.requestedUnits;

  return (
    <View style={[styles.card, { borderLeftColor: style.color }]}>
      <View style={styles.header}>
        <Text style={styles.units}>
          {item.deliveredUnits !== null
            ? item.deliveredUnits.toFixed(2)
            : item.requestedUnits.toFixed(2)}{' '}
          U
          {shortfall ? (
            <Text style={styles.requested}>
              {' '}
              of {item.requestedUnits.toFixed(2)} requested
            </Text>
          ) : null}
        </Text>
        <View style={[styles.badge, { backgroundColor: style.bg }]}>
          <Text style={[styles.badgeText, { color: style.color }]}>
            {style.label}
          </Text>
        </View>
      </View>

      <Text style={styles.time}>{formatDateTime(item.requestedAt)}</Text>

      <View style={styles.meta}>
        {item.glucoseMgdlAtCommand !== null ? (
          <Text style={styles.metaText}>
            Glucose {item.glucoseMgdlAtCommand} mg/dL
          </Text>
        ) : null}
        {item.temperatureCelsiusAtCommand !== null ? (
          <Text style={styles.metaText}>
            Cartridge {item.temperatureCelsiusAtCommand} °C
          </Text>
        ) : null}
        {/* Which limits authorised this dose. The reason treatment
            parameters are versioned and never overwritten. */}
        <Text style={styles.metaText}>
          Parameters v{item.parametersVersion} · max {item.maxBolusAtCommand} U
        </Text>
      </View>

      {item.temperatureAcknowledged ? (
        <Text style={styles.ack}>
          Delivered with a critical temperature acknowledged
        </Text>
      ) : null}

      {item.note ? <Text style={styles.note}>"{item.note}"</Text> : null}

      {item.errorMessage ? (
        <Text style={styles.error}>{item.errorMessage}</Text>
      ) : null}
    </View>
  );
}

export default function DeliveryHistoryScreen() {
  const history = useDeliveryHistory(50);

  if (history.isPending) {
    return (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  }

  if (history.isError) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Cannot reach the server.</Text>
      </View>
    );
  }

  return (
    <FlatList
      data={history.data.records}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => <Record item={item} />}
      contentContainerStyle={styles.list}
      refreshControl={
        <RefreshControl
          refreshing={history.isRefetching}
          onRefresh={history.refetch}
        />
      }
      ListHeaderComponent={
        <Text style={styles.intro}>
          {history.data.deliveredLast24h} U delivered in the last 24 hours.
          Records cannot be edited or removed.
        </Text>
      }
      ListEmptyComponent={<Text style={styles.muted}>No deliveries yet.</Text>}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  intro: { fontSize: 12, color: '#888', marginBottom: 6, lineHeight: 17 },
  card: {
    borderWidth: 1,
    borderColor: '#e5e5e5',
    borderLeftWidth: 3,
    borderRadius: 10,
    padding: 14,
    gap: 5,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  units: { fontSize: 16, fontWeight: '700', color: '#111', flexShrink: 1 },
  requested: { fontSize: 12, fontWeight: '400', color: '#888' },
  badge: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 3 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  time: { fontSize: 11, color: '#888' },
  meta: { gap: 1, marginTop: 2 },
  metaText: { fontSize: 11, color: '#777' },
  ack: { fontSize: 11, color: '#8a5300', marginTop: 2 },
  note: { fontSize: 12, color: '#444', fontStyle: 'italic' },
  error: { fontSize: 11, color: '#b3261e' },
  muted: { fontSize: 13, color: '#888', textAlign: 'center' },
});
