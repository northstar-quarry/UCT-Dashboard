/**
 * barsIDBMigrate.js: the bar store's lazy layout migration, one key at a time. The store's rules and transactions are
 * barsIDB.js's own (`_migrateInternals`); this module only decides what one migration step is. ⛔ It is loaded lazily
 * (lib/barsLayoutMigrate.js and its worker): nothing on the page's first load imports it.
 */
import { CHUNK_ROWS, chunkable, rowsChunkable, chunkMeta, groupByChunk, chunkKey, RECORD_LAYOUT_COLUMNAR } from './barsIDBChunks'
import { encodeColumns, timeKindOf } from './barsColumns'
import { _migrateInternals as I, _entryReadable, _CACHE_LOGIC_VERSION as CACHE_LOGIC_VERSION } from './barsIDB'

// ── LAYOUT 1 -> LAYOUT 2, ONE KEY AT A TIME (2026-12-02, no record read whole) ──────────────────────
// A record written before its layout was chunked (an intraday tail or `@hist` segment from before 2026-11-30, a D / W / M
// record from before this change, anything a pack import wrote) is read WHOLE by every reader until a write of its key
// turns it into chunks. For a key nothing writes (a symbol the member has not opened since) that never happens, so the
// records are also rewritten here, lazily: one key per call, only a record of MORE THAN CHUNK_ROWS rows that the reader
// would accept, never at boot and never in bulk (lib/barsLayoutMigrate.js decides when: a worker, input-quiet idle).
// ⛔ WHAT A MIGRATION MAY NEVER DO (each is railed in barsIDB.migrate.test.js):
//   - change a row: the chunks hold the record's own rows, capped exactly as its writer caps them;
//   - renew the record: `savedAt` (the D / W / M age bound), `createdAt` (the `@hist` age bound), `meta`, `sha` and every
//     other field are carried as they are, so nothing that was about to expire is kept alive;
//   - be seen half done: the chunks are staged under keys nothing lists, and ONE transaction then checks the record is
//     still the one read (`savedAt`) and puts the manifest. Until it commits every reader reads the old record; a page
//     closed, a quota error or another writer in between leaves the old record as it was (the staged chunks are dropped,
//     and the next commit of the key sweeps any that were not);
//   - strand an older tab: layout 2 is what every tab since 2026-11-30 reads; a whole-record write by any tab over the
//     manifest removes its chunks (`_putWhole`, `idbPut`, `_importBatch`), and this walk meets the key again.

/** `<SYM>_<tf>` or `<SYM>_<tf>@hist` -> { tf, history }; null for a chunk record's key or anything else. */
export function _parseRecordKey(key) {
  const k = String(key)
  if (k.includes('#')) return null
  const history = k.endsWith('@hist')
  const base = history ? k.slice(0, -5) : k
  const i = base.lastIndexOf('_')
  if (i <= 0 || i === base.length - 1) return null
  return { tf: base.slice(i + 1), history }
}

/**
 * Rewrite the layout 1 record under `key` as chunks (layout 3; a manifest's row chunks: `_migrateRowChunks`). Returns
 * 'migrated', 'partial', 'skip' (nothing to do: no record, already
 * chunked, CHUNK_ROWS rows or fewer, a timeframe that is not chunked, rows a chunk cannot hold, or a record the reader
 * refuses: its next write replaces it), 'conflict' (another writer changed the record meanwhile: nothing written) or
 * 'error' (the store refused: nothing changed).
 */
export async function idbMigrateKey(key) {
  const p = _parseRecordKey(key)
  if (!p) return 'skip'
  const { tf, history } = p
  if (!(chunkable(tf) || I.daily(tf, history))) return 'skip'
  let db
  try { db = await I.open() } catch { return 'error' }
  const e = await I.getRecord(db, key)
  if (I.isManifest(e)) return _migrateRowChunks(db, key, e, tf, history)
  if (!e || !Array.isArray(e.bars) || e.bars.length <= CHUNK_ROWS) return 'skip'
  if (!_entryReadable(e, tf, Date.now(), { history })) return 'skip'
  const rows = history ? I.capHistoryForWrite(e.bars) : I.capForWrite(tf, e.bars)
  if (!rowsChunkable(rows, tf)) return 'skip'
  const gen = I.nextGen()
  const groups = groupByChunk(rows, tf)
  const tk = timeKindOf(tf)
  const puts = groups.map(([id, r]) => ({ id, g: gen, rows: r, cols: encodeColumns(r, tk) }))
  const chunks = groups.map(([id, r], i) => ({ ...chunkMeta(id, r, tf), g: gen, cols: puts[i].cols ? 1 : 0 }))
  const { key: _k, bars: _b, ...carry } = e
  const manifest = {
    ...carry, layout: RECORD_LAYOUT_COLUMNAR, v: CACHE_LOGIC_VERSION, chunks, n: rows.length,
    firstT: rows[0].t, lastT: rows[rows.length - 1].t,
  }
  const step = { manifest, puts, dels: [], staged: false, keepSavedAt: true }
  for (const put of puts) {
    if (!(await I.stageChunk(db, key, put))) { await I.dropStaged(db, key, puts); return 'error' }
  }
  step.staged = true
  const res = await I.commitChunked(db, key, e, step)
  if (res === true) return 'migrated'
  await I.dropStaged(db, key, puts)
  return res === 'conflict' ? 'conflict' : 'error'
}

/** Row chunks of one manifest rewritten per call (a deep `@hist` segment has about forty: several calls). */
export const MIGRATE_CHUNKS_PER_CALL = 8
/**
 * ⚡ (2026-12-02, layout 3) A manifest's ROW chunks (written by layout 2 code: no `cols` mark) rewritten as columns, up
 * to MIGRATE_CHUNKS_PER_CALL of them, oldest first. The same rules as the layout 1 migration: only a manifest the
 * reader accepts; every rewritten chunk is read and verified as a reader reads it, staged under a new generation key
 * nothing lists, and one transaction then puts the manifest (the stored one must still be the one read: its `wseq`)
 * and removes the row chunks it no longer lists; `savedAt`, `createdAt`, `meta`, the row count and both ends are
 * carried, so nothing is renewed and no row changes. A reader meanwhile reads the old manifest and its row chunks,
 * whole, or the new one. Returns 'migrated' (no row chunk left), 'partial' (some rewritten, more left), 'skip',
 * 'conflict' or 'error'.
 */
async function _migrateRowChunks(db, key, e, tf, history) {
  const todo = e.chunks.filter((c) => c.cols == null)
  if (!todo.length) return 'skip'
  if (!I.manifestOk(e, I.tailGappedFor(tf), history, I.daily(tf, history))) return 'skip'
  const now = todo.slice(0, MIGRATE_CHUNKS_PER_CALL)
  const gen = I.nextGen()
  const tk = timeKindOf(tf)
  const puts = []
  for (const c of now) {
    const rows = I.chunkRows(await I.getRecord(db, chunkKey(key, c.id, c.g)), c)
    if (!rows) return 'skip'                          // not the listed chunk: the reader refuses this record too
    puts.push({ id: c.id, g: gen, rows, cols: encodeColumns(rows, tk) })
  }
  const byId = new Map(puts.map((p) => [p.id, p]))
  const chunks = e.chunks.map((c) => (byId.has(c.id) ? { ...c, g: gen, cols: byId.get(c.id).cols ? 1 : 0 } : c))
  const { key: _k, wseq: _w, savedAt: _s, ...carry } = e
  const step = {
    manifest: { ...carry, layout: RECORD_LAYOUT_COLUMNAR, chunks },
    puts, dels: now.map((c) => ({ id: c.id, g: c.g })), staged: false, keepSavedAt: true,
  }
  for (const put of puts) {
    if (!(await I.stageChunk(db, key, put))) { await I.dropStaged(db, key, puts); return 'error' }
  }
  step.staged = true
  const res = await I.commitChunked(db, key, e, step)
  if (res === true) return todo.length > now.length ? 'partial' : 'migrated'
  await I.dropStaged(db, key, puts)
  return res === 'conflict' ? 'conflict' : 'error'
}

/** Keys listed per walk piece (keys only: a chunk record's key costs nothing to skip). */
export const MIGRATE_KEY_PIECE = 200
/**
 * One slice of the walk over the store's keys, from the key after `after`: looks at up to `maxKeys` records and stops
 * after the first one it migrates. Returns { after, examined, migrated, done } (`after`: where the next slice goes on;
 * `done`: the walk reached the end of the store) or { error: true } when the store could not be read.
 */
export async function idbMigrateStep({ after = '', maxKeys = 8 } = {}) {
  let db
  try { db = await I.open() } catch { return { after, examined: 0, migrated: 0, done: false, error: true } }
  let piece
  try {
    piece = await new Promise((resolve, reject) => {
      const req = db.transaction(I.STORE, 'readonly').objectStore(I.STORE).getAllKeys(IDBKeyRange.lowerBound(after, true), MIGRATE_KEY_PIECE)
      req.onsuccess = () => resolve(req.result || [])
      req.onerror = () => reject(req.error)
    })
  } catch { return { after, examined: 0, migrated: 0, done: false, error: true } }
  let examined = 0, migrated = 0, cursor = after, walked = 0
  for (const k of piece) {
    const key = String(k)
    if (_parseRecordKey(key)) {
      if (examined >= maxKeys) break
      examined++
      const res = await idbMigrateKey(key)
      // (a manifest with row chunks left: the next slice goes on with this same key)
      if (res === 'partial') { migrated++; break }
      if (res === 'migrated') migrated++
    }
    cursor = key
    walked++
    if (migrated) break
  }
  return { after: cursor, examined, migrated, done: walked === piece.length && piece.length < MIGRATE_KEY_PIECE }
}
