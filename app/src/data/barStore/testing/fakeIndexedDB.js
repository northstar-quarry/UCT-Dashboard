// Test-only: a minimal in-memory `indexedDB` — just the surface utils/barsIDB uses (open
// with onupgradeneeded, one object store with keyPath, readonly / readwrite transactions,
// get / put / delete / getAllKeys, tx.oncomplete). Requests settle on microtasks (never on
// timers, so suites with fake timers still progress), values are structured-cloned on put
// and get like the real thing. Never imported by product code.
import { decodeColumns, encodeColumns } from '../../../utils/barsColumns'

// A key range (IDBKeyRange.bound): the fake's own, installed as `globalThis.IDBKeyRange` when the engine has none.
export const FakeKeyRange = {
  bound(lower, upper, lowerOpen = false, upperOpen = false) {
    return { lower, upper, lowerOpen, upperOpen, includes(k) { return (lowerOpen ? k > lower : k >= lower) && (upperOpen ? k < upper : k <= upper) } }
  },
  lowerBound(lower, open = false) { return { lower, lowerOpen: open, includes(k) { return open ? k > lower : k >= lower } } },
}
const isRange = (k) => !!k && typeof k === 'object' && typeof k.includes === 'function'
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)))
const later = (fn) => Promise.resolve().then(fn)

export function createFakeIndexedDB() {
  const conns = []        // every connection opened
  const dbs = new Map()   // name → { version, stores: Map<name, {keyPath, rows: Map}> }
  let puts = 0
  let gets = 0
  let rowsRead = 0
  const readLog = []
  const putLog = []
  /** `_onPut(fn)`: called with (key, value) before every put lands. A throw FAILS the put (a quota error): its
   *  transaction aborts and everything it wrote is rolled back, as the real engine does. */
  let onPut = null
  const txLog = []   // every readwrite transaction: the keys it put, in order

  function makeDb(rec) {
    const db = {
      _closed: false,
      objectStoreNames: { contains: (n) => rec.stores.has(n) },
      createObjectStore(n, { keyPath }) { rec.stores.set(n, { keyPath, rows: new Map() }) },
      deleteObjectStore(n) { rec.stores.delete(n) },
      close() { db._closed = true },
      onversionchange: null,
      transaction(name, mode = 'readonly') {
        if (db._closed) throw new Error('InvalidStateError: the connection is closed')
        const st = rec.stores.get(name)
        if (!st) throw new Error(`no store ${name}`)
        let pending = 0
        let finished = false
        const tx = { oncomplete: null, onerror: null, onabort: null }
        // readwrite transactions on the store run one after another, as the real engine schedules them: a readwrite
        // transaction's requests wait until the one created before it has completed
        let gate = null
        let release = () => {}
        const txRec = mode === 'readwrite' ? { puts: [] } : null
        if (txRec) txLog.push(txRec)
        if (mode === 'readwrite') {
          gate = rec.rwTail || null
          rec.rwTail = new Promise((r) => { release = r })
        }
        let open = !gate
        const opening = gate ? gate.then(() => { open = true }) : null
        const settle = () => { if (pending === 0 && !finished) { finished = true; release(); later(() => tx.oncomplete?.()) } }
        // a readwrite transaction's rollback copy, taken when its first request runs
        let before = null
        let aborted = false
        const abort = (err) => {
          if (finished) return
          aborted = true
          finished = true
          if (before) { st.rows.clear(); for (const [k, v] of before) st.rows.set(k, v) }
          release()
          later(() => tx.onabort?.({ target: { error: err } }))
        }
        const request = (fn) => {
          const req = { result: undefined, onsuccess: null, onerror: null }
          pending++
          const run = () => {
            if (aborted) return
            if (mode === 'readwrite' && !before) before = new Map(st.rows)
            try { req.result = fn() } catch (err) { abort(err); return }
            // (a throw inside the callback ABORTS the transaction, as the real engine does)
            try { req.onsuccess?.({ target: req }) } catch (err) { abort(err); throw err } finally { pending--; settle() }
          }
          if (opening && !open) opening.then(() => later(run)); else later(run)
          return req
        }
        tx.objectStore = () => ({
          get: (k) => request(() => {
            gets++
            if (!st.rows.has(k)) return undefined
            const v = clone(st.rows.get(k))
            // (a columnar chunk record's rows are materialised by its reader: they count as rows read)
            const n = Array.isArray(v?.bars) ? v.bars.length : (v && ArrayBuffer.isView(v.t) && Number.isInteger(v.n) ? v.n : 0)
            rowsRead += n
            readLog.push({ key: k, rows: n })
            return v
          }),
          put: (v) => request(() => { if (onPut) onPut(v[st.keyPath], v); puts++; putLog.push(v[st.keyPath]); if (txRec) txRec.puts.push(v[st.keyPath]); st.rows.set(v[st.keyPath], clone(v)); return v[st.keyPath] }),
          delete: (k) => request(() => {
            if (isRange(k)) { for (const key of [...st.rows.keys()]) if (k.includes(key)) st.rows.delete(key) } else st.rows.delete(k)
          }),
          getAllKeys: (range, count) => request(() => {
            let keys = [...st.rows.keys()].sort()
            if (isRange(range)) keys = keys.filter((x) => range.includes(x))
            return count ? keys.slice(0, count) : keys
          }),
        })
        if (opening) opening.then(() => later(settle))
        else later(settle)
        return tx
      },
    }
    return db
  }

  const api = {
    open(name, version) {
      const req = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null }
      later(() => {
        let rec = dbs.get(name)
        const upgrade = !rec || rec.version < version
        if (!rec) { rec = { version, stores: new Map() }; dbs.set(name, rec) }
        const db = makeDb(rec)
        conns.push(db)
        req.result = db
        if (upgrade) { rec.version = version; req.onupgradeneeded?.({ target: req }) }
        req.onsuccess?.({ target: req })
      })
      return req
    },
    /** Test helpers. */
    _rows(name = 'uct_bars_v1', store = 'bars') { return dbs.get(name)?.stores.get(store)?.rows ?? new Map() },
    _clear() { for (const rec of dbs.values()) for (const st of rec.stores.values()) st.rows.clear() },
    /** The store's LOGICAL records: a layout 2 manifest with its chunks' rows assembled as `bars` (chunk records left
     *  out), every other record as it is. What a reader sees, whatever the layout. */
    _records(name = 'uct_bars_v1', store = 'bars') {
      const rows = dbs.get(name)?.stores.get(store)?.rows ?? new Map()
      const out = new Map()
      for (const [k, v] of rows) {
        if (/#\d+(\.[0-9a-z]+)?$/.test(String(k))) continue
        if (v && (v.layout === 2 || v.layout === 3) && Array.isArray(v.chunks) && !Array.isArray(v.bars)) {
          const bars = [].concat(...v.chunks.map((c) => chunkRowsOf(rows.get(`${k}#${String(c.id).padStart(9, '0')}${c.g ? `.${c.g}` : ''}`)) || []))
          out.set(k, { ...v, bars })
        } else out.set(k, v)
      }
      return out
    },
    _puts() { return puts },
    /** `fn(key, value)` before every put lands (null: none). A throw fails the put and aborts its transaction. */
    _onPut(fn) { onPut = fn },
    /** Another connection asks for a schema upgrade: every open connection's `onversionchange` fires. */
    _fireVersionChange() { for (const c of conns) { if (!c._closed) c.onversionchange?.({ target: c }) } },
    _connections() { return conns },
    /** Every readwrite transaction so far, with the keys each put (in order). */
    _txLog() { return txLog },
    /** Records put so far, not counting layout 2 chunk records (`<key>#<id>`): one per write of a series. */
    _recordPuts() { return putLog.filter((k) => !/#\d+(\.[0-9a-z]+)?$/.test(String(k))).length },
    _gets() { return gets },
    /** Bar rows deserialized by every `get` so far (a record's `bars` length), and the per-get log. */
    _rowsRead() { return rowsRead },
    _readLog() { return readLog },
  }
  return api
}

/** A stored chunk record's rows, whichever way it holds them (rows, or columns: barsColumns.js); null for neither. */
export function chunkRowsOf(rec) {
  if (!rec) return null
  return Array.isArray(rec.bars) ? rec.bars : decodeColumns(rec)
}
/** `rec` holding `rows` instead, stored the way `rec` is stored (a test altering a chunk in place). */
export function chunkWithRows(rec, rows) {
  if (Array.isArray(rec.bars)) return { ...rec, bars: rows }
  const cols = encodeColumns(rows, rec.tk)
  if (!cols) throw new Error('chunkWithRows: these rows cannot be stored as columns')
  return { key: rec.key, ...cols }
}

/** Install as `globalThis.indexedDB` (returns the fake). */
export function installFakeIndexedDB() {
  const fake = createFakeIndexedDB()
  globalThis.indexedDB = fake
  if (typeof globalThis.IDBKeyRange === 'undefined') globalThis.IDBKeyRange = FakeKeyRange
  return fake
}
