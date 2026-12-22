// tools/ffseed_wm_parity_derive.mjs — the DEVICE's W / M from D, run by tools/ffseed_wm_parity.py.
//
//   node tools/ffseed_wm_parity_derive.mjs <in.json> <out.json>
//
// in.json  {nowMs, symbols: {SYM: {t: [...unix s], o, h, l, c, v}}}   (whole D columns, as a full-depth device copy)
//          and, in pack mode (2026-12-02), packs: {SYM: {W: {asof, t, o, h, l, c, v} | null, M: ...}}: the symbol's rows
//          from the published W / M packs. Then the answer is `composeServed` (the pack's rows, the as-of period onward
//          from the D copy): what a device serves since tfs.DEVICE_WM_FROM_PACKS.
// out.json {SYM: {W: {t, o, h, l, c, v, forming} | {why}, M: ...}}
//
// It imports the SHIPPED module, unchanged (app/src/data/deviceStore/resample.js `deriveServed` / `composeServed`, over
// utils/resampleBars), through the resolve hook headless_work_hooks.mjs registers (vite resolves extensionless relative
// imports; bare node does not). Pure: no network, no store.
import { register } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'

register('./headless_work_hooks.mjs', import.meta.url)

const { deriveServed, composeServed } = await import('../app/src/data/deviceStore/resample.js')
const COLS = ['t', 'o', 'h', 'l', 'c', 'v']
/** One symbol's pack rows as the engine hands them to the page (engine.js `_lookup`: pack, asof, whole, through). */
function packCols(p) {
  if (!p) return null
  const cols = { pack: true, ...(p.whole === false ? { seriesFrom: p.historyRev, build: 'b' } : { whole: true }), ...(Number.isSafeInteger(p.endedOn) ? { endedOn: p.endedOn } : {}), asof: p.asof, through: Date.UTC(+p.asof.slice(0, 4), +p.asof.slice(5, 7) - 1, +p.asof.slice(8, 10)) / 1000 + 86400 }
  for (const k of COLS) cols[k] = Float64Array.from(p[k])
  return cols
}

const [, , inPath, outPath] = process.argv
const input = JSON.parse(await readFile(inPath, 'utf8'))
const out = {}
for (const [sym, d] of Object.entries(input.symbols)) {
  const cols = { whole: true, through: input.nowMs / 1000, build: 'b' }
  for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) cols[k] = Float64Array.from(d[k])
  out[sym] = {}
  for (const tf of ['W', 'M']) {
    const r = input.packs ? composeServed(packCols(input.packs[sym]?.[tf]), cols, tf, input.nowMs) : deriveServed(cols, tf, input.nowMs)
    out[sym][tf] = r.cols
      ? { ...Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k, Array.from(r.cols[k])])), forming: r.cols.forming ?? null }
      : { why: r.why }
  }
}
await writeFile(outPath, JSON.stringify(out))
