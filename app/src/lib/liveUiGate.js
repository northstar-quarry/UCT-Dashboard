// app/src/lib/liveUiGate.js
//
// ⭐ (2026-12-15, the low-end rig in a live session) THE SLOT FOR THE LIVE READOUTS' GATE. The quote stores (lib/priceStreamManager,
// hooks/livePriceStore, hooks/useRealtimeBarPrices) hand each readout's re-render tell to `liveUiGate(fn)` first: true = the gate
// took it (it runs `fn` later), false or no gate = told at once, as before. The gate itself (components/chart/liveUiQueue.js,
// installed by pressBoard.js) lives in the chart's chunk: this module is in the app's entry chunk (the Notebook's first-open
// bytes are a budget), so it holds the slot and nothing else.
export let liveUiGate = null
/** (liveUiQueue.js) install the gate: `(fn) => boolean`; null removes it. */
export function setLiveUiGate(gate) { liveUiGate = gate }
