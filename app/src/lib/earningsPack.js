// app/src/lib/earningsPack.js
//
// Every company's earnings record, held in this page's memory, so an earnings table is drawn in
// the same render that learns the symbol. Built overnight (api/services/earnings_pack.py): the
// same payload `/api/earnings-intel/{sym}` answers, packed.
//
// The shards are immutable URLs, so the browser's own HTTP cache keeps them between visits and a
// return costs one small manifest read. Each company stays TEXT in memory (about 6 KB) and is
// parsed when it is looked at; parsing thousands up front would cost a second nobody asked for.
//
// Strictly additive: anything missing here, the panel asks the server for exactly as before.
import { whenFirstChartPainted } from './firstChartPaint'
import { isAppVisible } from './deskVisibility'
import { packsSkipped } from './lightPacks'

export const PACK_FORMAT = 1
const RECHECK_MS = 2 * 3600 * 1000
const MEMO_MAX = 64

let _records = new Map()   // sym -> { text, strings }
let _memo = new Map()      // sym -> decoded payload (one object per symbol, so a render sees no change)
let _version = null
let _started = false

/** Unpack one value. The other half of `encode` in api/services/earnings_pack.py. */
export function decode(v, strings) {
  if (Array.isArray(v)) return v.map(x => decode(x, strings))
  if (v === null || typeof v !== 'object') return v
  if ('$c' in v) {
    const cols = strings[v.$c]
    return v.$r.map(row => {
      const o = {}
      for (let i = 0; i < cols.length; i++) o[cols[i]] = decode(row[i], strings)
      return o
    })
  }
  if ('$s' in v) return strings[v.$s]
  const o = {}
  for (const k of Object.keys(v)) o[k] = decode(v[k], strings)
  return o
}

/** The record held for `sym`, or undefined. Synchronous: no promise, no storage. */
export function packedEarnings(sym) {
  const s = (sym || '').toUpperCase()
  const hit = _memo.get(s)
  if (hit) return hit
  const rec = _records.get(s)
  if (!rec) return undefined
  let out
  try { out = decode(JSON.parse(rec.text), rec.strings) } catch { _records.delete(s); return undefined }
  if (_memo.size >= MEMO_MAX) _memo.delete(_memo.keys().next().value)
  _memo.set(s, out)
  return out
}

/** `newer` with the older quarters only `older` carries: the pack travels with three years. */
function deeper(newer, older) {
  const have = newer.quarters || []
  const last = have[have.length - 1]
  if (!last || (older.quarters || []).length <= have.length) return newer
  const place = q => q.fiscal_year * 4 + q.fiscal_quarter
  const rest = older.quarters.filter(q => place(q) < place(last))
  return rest.length ? { ...newer, quarters: [...have, ...rest] } : newer
}

/** The newer of two answers about one company. A server can hold an older build than the pack. */
export function newerEarnings(a, b) {
  if (!a || !b) return a || b
  const at = x => Number(x?.meta?.retrieved_at) || 0
  const [newer, older] = at(b) > at(a) ? [b, a] : [a, b]
  return deeper(newer, older)
}

const idle = () => new Promise(resolve => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 4000 })
  else setTimeout(resolve, 50)
})

const getJson = async (url) => {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return r.json()
}

/** Read the live pack, one shard per idle moment. Keeps what it holds until the new one is whole. */
export async function loadEarningsPack() {
  let m
  try { m = await getJson('/api/earningspack/manifest') } catch { return false }
  if (!m?.version || m.format !== PACK_FORMAT || !Array.isArray(m.shards)) return false
  if (m.version === _version) return true
  const first = _version === null
  const next = new Map()
  let whole = true
  for (const sh of m.shards) {
    await idle()
    try {
      const body = await getJson(`/api/earningspack/${m.version}/${sh.idx}`)
      for (const sym of Object.keys(body.t)) {
        const rec = { text: body.t[sym], strings: body.strings }
        next.set(sym, rec)
        // Nothing to keep consistent on a first load: each company is ready as it lands.
        if (first) _records.set(sym, rec)
      }
    } catch { whole = false }
  }
  if (!whole) return false          // asked again on the next check
  _records = next
  _memo = new Map()
  _version = m.version
  return true
}

// ── a result that landed while the page was open ──
const CHANGED_MS = 15 * 1000
let _changed = new Map()   // sym -> when the server rebuilt it (its record's own retrieved_at)
let _since = 0
let _flash = {}          // sym -> the quarter only the newswire has so far
let _flashText = '{}'
let _filed = {}          // sym -> {at, url}: the SEC has its earnings release, the table not yet
let _filedText = '{}'
const _listeners = new Set()

/** When the server last rebuilt `sym` on a report, 0 when it has not. */
export const earningsChangedAt = (sym) => _changed.get((sym || '').toUpperCase()) || 0

/** The preliminary quarter for `sym`, from the newswire, or undefined. The same object until it moves. */
export const earningsFlash = (sym) => _flash[(sym || '').toUpperCase()]

/** When the SEC accepted `sym`'s earnings release and where it is ({at, url}), or undefined. */
export const earningsFiled = (sym) => _filed[(sym || '').toUpperCase()]

/** Called whenever a company has reported. Returns the way to stop. */
export function onEarningsChanged(fn) {
  _listeners.add(fn)
  return () => { _listeners.delete(fn) }
}

/** Ask which companies have reported since the last time. */
export async function checkEarningsChanged() {
  let m
  try { m = await getJson(`/api/earningspack/changed?since=${_since}`) } catch { return }
  const rows = Object.entries(m?.changed || {})
  const flash = m?.flash || {}
  const text = JSON.stringify(flash)
  const filed = m?.filed || {}
  const filedText = JSON.stringify(filed)
  if (!rows.length && text === _flashText && filedText === _filedText) return
  if (text !== _flashText) { _flash = flash; _flashText = text }
  if (filedText !== _filedText) { _filed = filed; _filedText = filedText }
  for (const [sym, at] of rows) {
    _changed.set(sym, at)
    if (at > _since) _since = at
  }
  _listeners.forEach(fn => fn())
}

/** Once per page: after its first chart has drawn, then every two hours it is on screen. */
export function initEarningsPack() {
  if (_started) return
  _started = true
  // A member who asked their browser to spare data keeps the per-company reads.
  if (typeof navigator !== 'undefined' && navigator.connection?.saveData) return
  // ⭐ So does a LIGHT browser (lib/lightPacks.js: the iOS / Android app, and a browser that opted in), app defect P2
  // (2026-12-20). The pack is 16 shards, ~51 MB of JSON text (5,721 companies) held in the page's memory, read again on
  // every launch: in the app's emulation it kept the network busy ~4 s after the chart had drawn on every /charts load,
  // and on an iPhone it is ~100 MB of the web view's heap for tables only the company sheet shows. The sheet asks the
  // server for its one company (`/api/earnings-intel/{sym}`), as it does before the pack lands anyway. The "a company
  // reported" check below is one small read and stays.
  if (!packsSkipped()) {
    whenFirstChartPainted(() => { loadEarningsPack() })
    setInterval(() => { if (isAppVisible()) loadEarningsPack() }, RECHECK_MS)
  }
  setInterval(() => { if (isAppVisible()) checkEarningsChanged() }, CHANGED_MS)
}

/** Test seam. */
export function __resetEarningsPack() {
  _records = new Map(); _memo = new Map(); _version = null; _started = false
  _changed = new Map(); _since = 0; _listeners.clear(); _flash = {}; _flashText = '{}'
  _filed = {}; _filedText = '{}'
}
