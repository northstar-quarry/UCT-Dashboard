// The Focus layout's one entrance (pages/Screener.jsx), like the boards' (workspace/door.js). A file of its own so the
// Screener page's chunk, which every member who opens the Screener loads, does not carry the list of what the Focus
// layout loads (Vite writes a lazy import's preload list into the file that asks for it): ~140 chunk names, ~1.5 KB gz
// (/screener in docs/test-data/phone-perf-budgets.json). The Focus layout is owner-only behind a flag.
export const open = () => import('./FocusScreener')
