import { StyleSheet, Text, View } from 'react-native';
import { LineChart } from 'react-native-gifted-charts';
import {
  formatTimeLabel,
  labelIndices,
  splitIntoSegments,
  toChartData,
} from '../utils/chartData';

const CHART_HEIGHT = 180;
const AXIS_LABEL_STYLE = { fontSize: 10, color: '#999' };
const LINE_COLOR = '#c2571a';

// Readings are stored only on change, with a heartbeat at least once a
// minute. They are placed onto a fixed grid so the x axis is real time.
const STEP_MS = 5 * 60 * 1000;
// No stored reading for this long means the device was not being read:
// drawn as a gap rather than a carried-forward flat line.
const GAP_MS = 3 * 60 * 1000;
// Safe midpoint. Within a bucket the reading furthest from it is kept so a
// brief excursion is never averaged or skipped out of the chart.
const MID_C = 16;

function toGrid(readings, toIso) {
  if (readings.length === 0) return [];

  const times = readings.map((r) => new Date(r.recordedAt).getTime());
  const end = new Date(toIso).getTime();
  const points = [];
  let i = 0;
  let last = null;

  for (let t = times[0]; t <= end + STEP_MS - 1; t += STEP_MS) {
    const bucketEnd = Math.min(t + STEP_MS, end + 1);
    let pick = null;

    while (i < readings.length && times[i] < bucketEnd) {
      const c = readings[i].celsius;
      if (pick === null || Math.abs(c - MID_C) > Math.abs(pick - MID_C)) pick = c;
      last = { celsius: c, at: times[i] };
      i += 1;
    }

    if (pick !== null) {
      points.push({ t: new Date(t).toISOString(), value: pick });
    } else if (last && t - last.at <= GAP_MS) {
      points.push({ t: new Date(t).toISOString(), value: last.celsius });
    } else {
      points.push({ t: new Date(t).toISOString(), value: null });
    }
  }

  return points;
}

function bounds(values, thresholds) {
  const lo = Math.min(...values, thresholds.criticalLowC);
  const hi = Math.max(...values, thresholds.warningHighC);
  return { min: Math.floor(lo / 5) * 5, max: Math.ceil(hi / 5) * 5 + 5 };
}

export default function TemperatureChart({ history }) {
  const { readings, thresholds, to } = history;
  const grid = toGrid(readings, to);
  const segments = splitIntoSegments(grid);

  if (segments.length === 0) {
    return <Text style={styles.muted}>No readings to chart.</Text>;
  }

  const b = bounds(
    grid.filter((p) => p.value !== null).map((p) => p.value),
    thresholds
  );

  // Same approach as the glucose chart: the longest run drives the axis,
  // shorter runs either side of a gap are extra datasets.
  const ordered = [...segments].sort((a, c) => c.length - a.length);
  const primary = ordered[0];
  const extras = ordered.slice(1, 3);
  const labelled = labelIndices(primary.length, 4);

  // Fresh objects only: the chart library mutates what it is given.
  const chartData = primary.map((p, i) => ({
    value: p.value,
    ...(labelled.has(i)
      ? { label: formatTimeLabel(p.t), labelTextStyle: { ...AXIS_LABEL_STYLE } }
      : {}),
    hideDataPoint: primary.length > 40,
  }));

  const refLine = (value, color) => ({
    color,
    dashWidth: 4,
    dashGap: 4,
    thickness: 1,
    labelText: `${value}°`,
    labelTextStyle: { ...AXIS_LABEL_STYLE, color },
  });

  return (
    <View style={styles.wrap}>
      <View style={styles.chartWrap}>
        <LineChart
          data={chartData}
          data2={extras[0] ? toChartData(extras[0]) : undefined}
          data3={extras[1] ? toChartData(extras[1]) : undefined}
          height={CHART_HEIGHT}
          initialSpacing={8}
          endSpacing={8}
          adjustToWidth
          thickness={2}
          color={LINE_COLOR}
          color2={LINE_COLOR}
          color3={LINE_COLOR}
          dataPointsColor={LINE_COLOR}
          dataPointsRadius={2}
          yAxisOffset={b.min}
          maxValue={b.max - b.min}
          noOfSections={4}
          yAxisTextStyle={AXIS_LABEL_STYLE}
          rulesColor="#eee"
          yAxisColor="#ddd"
          xAxisColor="#ddd"
          showReferenceLine1
          referenceLine1Position={thresholds.criticalLowC - b.min}
          referenceLine1Config={refLine(thresholds.criticalLowC, '#b3261e')}
          showReferenceLine2
          referenceLine2Position={thresholds.warningHighC - b.min}
          referenceLine2Config={refLine(thresholds.warningHighC, '#b26a00')}
        />
      </View>

      <View style={styles.legendRow}>
        <Text style={styles.legendText}>
          Safe {thresholds.criticalLowC}–{thresholds.warningHighC} °C
        </Text>
        {segments.length > 1 ? (
          <Text style={styles.legendText}>
            {segments.length - 1} gap{segments.length > 2 ? 's' : ''} in data
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  chartWrap: { marginLeft: -8 },
  legendRow: { flexDirection: 'row', justifyContent: 'space-between' },
  legendText: { fontSize: 11, color: '#888' },
  muted: { fontSize: 13, color: '#888' },
});
