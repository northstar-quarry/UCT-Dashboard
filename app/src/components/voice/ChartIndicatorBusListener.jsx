import { useEffect } from 'react'
import useChartIndicatorBus from '../../hooks/useChartIndicatorBus'
import { addIndicator } from '../../utils/chartBus'

/**
 * THE ONE MOUNT of the chart bus's indicator listener. Its own lazy chunk: `ChartIndicatorBusGate` loads
 * it the first time a voice tool asks for an indicator (why: that file's header).
 *
 * The event that made the gate load this arrived before this listener existed, and so may others while
 * the code was on its way. `takeQueued()` returns them and tells the gate to stop collecting; each is put
 * back on the bus, where the listener subscribed one line above hears it. Effects of one component run in
 * order, so the subscription is in place before the first replay. A second pass (React's development
 * double-run) gets an empty queue.
 */
export default function ChartIndicatorBusListener({ takeQueued }) {
  useChartIndicatorBus()
  useEffect(() => {
    for (const detail of takeQueued()) addIndicator(detail && detail.indicator)
  }, [takeQueued])
  return null
}
