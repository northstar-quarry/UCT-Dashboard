// The shell parser's one entrance for the palette's terminal row (usePaletteCommandRow.js). A file of its own because Vite
// writes a lazy import's preload list into the chunk that asks for it, and the palette's chunk is always mounted on
// every page (docs/test-data/phone-perf-budgets.json always_mounted). Through this door the parser's list (~10 chunk
// names) lives in the door's chunk; the hook already fetches it on the palette's mount, long before a first keystroke.
export const open = () => import('./paletteGrammar')
