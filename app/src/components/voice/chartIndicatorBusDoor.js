// The chart bus listener's one entrance (components/voice/ChartIndicatorBusGate.jsx). A file of its own because Vite
// writes a lazy import's preload list into the chunk that asks for it: the listener pulls the indicator catalog and the
// registries (~32 chunk names), and the gate rides GlobalVoiceLayer, an always-mounted chunk on every page of every paid
// member (docs/test-data/phone-perf-budgets.json always_mounted). Through this door the list lives in the door's chunk,
// fetched only on the first spoken add-indicator, which already waits for a load (the gate queues and replays events).
export const open = () => import('./ChartIndicatorBusListener')
