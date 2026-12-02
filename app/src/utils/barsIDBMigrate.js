/**
 * barsIDBMigrate.js: the bar store's lazy layout migration, one key at a time. The store's rules and transactions are
 * barsIDB.js's own (`_migrateInternals`); this module only decides what one migration step is. ⛔ It is loaded lazily
 * (lib/barsLayoutMigrate.js and its worker): nothing on the page's first load imports it.
 */
import { CHUNK_ROWS, chunkable, rowsChunkable, hashRows, chunkKey } from './barsIDBChunks'
import { _migrateInternals as I, _entryReadable } from './barsIDB'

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
//   - be seen half done: the chunks are staged under keys nothing lists, and ONE readwrite transaction then commits
//     the key. Until it commits every reader reads the old record; a page closed, a quota error or another writer in
//     between leaves the old record as it was (the staged chunks are dropped, and the next commit of the key sweeps
//     any that were not);
//   - ⛔ RACE THE MAIN WRITER (the lead's condition for this second importer of the store, 2026-12-02): the commit's
//     transaction READS THE RECORD AGAIN and puts a manifest only if that record's rows are, row for row and value for
//     value (count and content hash), the rows the staged chunks were cut from; every other field of the manifest
//     (`savedAt`, `createdAt`, `meta`, `sha`, ...) is taken from the record that transaction read, never from the
//     earlier read. So a save or a delta that lands in between is never reverted and never lost: if it changed a row
//     the migration writes nothing ('conflict'), and if it changed only a stamp the stamp it wrote is the one kept;
//   - touch the store itself or write a record shape of its own: every read, list, stage and commit is barsIDB's own
//     helper (`_migrateInternals`), and the manifest is built there;
//   - hold the store against the page: `shouldStop` is asked before every staged chunk and before the commit (a press
//     on the page, a schema upgrade elsewhere); a stop drops what was staged and changes nothing ('yield');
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
export async function idbMigrateKey(key, { shouldStop = null } = {}) {
  const stop = () => { try { return !!(shouldStop && shouldStop()) } catch { return true } }
  const p = _parseRecordKey(key)
  if (!p) return 'skip'
  const { tf, history } = p
  if (!(chunkable(tf) || I.daily(tf, history))) return 'skip'
  let db
  try { db = await I.open() } catch { return 'error' }
  const e = await I.getRecord(db, key)
  if (I.isManifest(e)) return _migrateRowChunks(db, key, e, tf, history, stop)
  if (!e || !Array.isArray(e.bars) || e.bars.length <= CHUNK_ROWS) return 'skip'
  if (!_entryReadable(e, tf, Date.now(), { history })) return 'skip'
  const rows = history ? I.capHistoryForWrite(e.bars) : I.capForWrite(tf, e.bars)
  if (!rowsChunkable(rows, tf)) return 'skip'
  const { puts, shape } = I.wholeAsChunks(rows, tf, I.nextGen())
  const readN = e.bars.length
  const readHash = hashRows(e.bars)
  // the manifest, from the record the COMMIT's transaction reads: its rows must be the rows read here (the staged chunks
  // are theirs), and every other field is that record's own
  const recheck = (cur) => {
    if (!cur || I.isManifest(cur) || !Array.isArray(cur.bars) || cur.bars.length !== readN || hashRows(cur.bars) !== readHash) return null
    const { key: _k, bars: _b, ...carry } = cur
    return { ...carry, ...shape }
  }
  const step = { manifest: shape, recheck, puts, dels: [], staged: false, keepSavedAt: true }
  for (const put of puts) {
    if (stop()) { await I.dropStaged(db, key, puts); return 'yield' }
    if (!(await I.stageChunk(db, key, put))) { await I.dropStaged(db, key, puts); return 'error' }
  }
  if (stop()) { await I.dropStaged(db, key, puts); return 'yield' }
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
 * nothing lists, and one transaction then puts the manifest (the stored one must still be the one read: its write count)
 * and removes the row chunks it no longer lists; `savedAt`, `createdAt`, `meta`, the row count and both ends are
 * carried, so nothing is renewed and no row changes. A reader meanwhile reads the old manifest and its row chunks,
 * whole, or the new one. Returns 'migrated' (no row chunk left), 'partial' (some rewritten, more left), 'skip',
 * 'conflict' or 'error'.
 */
async function _migrateRowChunks(db, key, e, tf, history, stop) {
  const todo = e.chunks.filter((c) => c.cols == null)
  if (!todo.length) return 'skip'
  if (!I.manifestOk(e, I.tailGappedFor(tf), history, I.daily(tf, history))) return 'skip'
  const now = todo.slice(0, MIGRATE_CHUNKS_PER_CALL)
  const gen = I.nextGen()
  const puts = []
  for (const c of now) {
    if (stop()) return 'yield'
    const rows = I.chunkRows(await I.getRecord(db, chunkKey(key, c.id, c.g)), c)
    if (!rows) return 'skip'                          // not the listed chunk: the reader refuses this record too
    puts.push(I.chunkAsColumns(c, rows, tf, gen))
  }
  // the manifest, from the one the COMMIT's transaction reads (the commit refuses any whose write count moved: every
  // write of a manifest moves it, so the chunks rewritten here are still the ones it lists)
  // ⛔ (review of #3740, F3) …and the count alone is not proof: a manifest deleted and written again (`idbDelete`, an older
  // tab's whole record, then a fresh chunked write by code that counts from 1) can carry the count read here. Every chunk
  // rewritten here must still be listed under the same record (`g`) with the same rows (`h`, `n`), or nothing is put: a
  // staged chunk of the old rows listed under the new manifest would make the key unreadable AND unwritable (a write
  // never merges into a manifest whose chunk it cannot read).
  const recheck = (cur) => {
    if (!I.isManifest(cur)) return null
    const listed = new Map(cur.chunks.map((c) => [c.id, c]))
    for (const c of now) {
      const k = listed.get(c.id)
      if (!k || k.g !== c.g || k.h !== c.h || k.n !== c.n) return null
    }
    return I.manifestWithPuts(cur, puts)
  }
  const step = { manifest: I.manifestWithPuts(e, puts), recheck, puts, dels: now.map((c) => ({ id: c.id, g: c.g })), staged: false, keepSavedAt: true }
  for (const put of puts) {
    if (stop()) { await I.dropStaged(db, key, puts); return 'yield' }
    if (!(await I.stageChunk(db, key, put))) { await I.dropStaged(db, key, puts); return 'error' }
  }
  if (stop()) { await I.dropStaged(db, key, puts); return 'yield' }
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
 * `shouldStop()` (the page pressed): the slice ends where it is, `yielded: true`, and a migration under way writes
 * nothing. `stop: true`: the walk must END for this page (another connection is upgrading the store, or the open was
 * blocked): this connection has been closed, and nothing was written after that was seen.
 */
export async function idbMigrateStep({ after = '', maxKeys = 8, shouldStop = null } = {}) {
  const fail = (extra) => ({ after, examined: 0, migrated: 0, done: false, error: true, ...extra })
  const v0 = I.versionChanges()
  const upgraded = () => I.versionChanges() !== v0
  const stop = () => upgraded() || !!(shouldStop && shouldStop())
  let db
  try { db = await I.open() } catch (err) { return fail(/blocked/i.test(String(err?.message)) ? { stop: true } : {}) }
  let piece
  try { piece = await I.keysAfter(db, after, MIGRATE_KEY_PIECE) } catch { return fail(upgraded() ? { stop: true } : {}) }
  let examined = 0, migrated = 0, cursor = after, walked = 0, yielded = false
  for (const k of piece) {
    const key = String(k)
    if (stop()) { yielded = true; break }
    if (_parseRecordKey(key)) {
      if (examined >= maxKeys) break
      examined++
      const res = await idbMigrateKey(key, { shouldStop: stop })
      if (res === 'yield') { yielded = true; break }          // (the next slice meets this key again)
      // (a manifest with row chunks left: the next slice goes on with this same key)
      if (res === 'partial') { migrated++; break }
      if (res === 'migrated') migrated++
    }
    cursor = key
    walked++
    if (migrated) break
  }
  return {
    after: cursor, examined, migrated,
    done: !yielded && walked === piece.length && piece.length < MIGRATE_KEY_PIECE,
    ...(yielded ? { yielded: true } : {}), ...(upgraded() ? { stop: true } : {}),
  }
}
