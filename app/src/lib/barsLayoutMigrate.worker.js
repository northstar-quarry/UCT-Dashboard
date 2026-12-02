/**
 * barsLayoutMigrate.worker.js: runs one slice of the bar store's layout walk off the main thread (the old record's
 * structured clone is paid here; see barsLayoutMigrate.js for when, utils/barsIDBMigrate.js `idbMigrateKey` for what).
 *
 * Protocol, correlated by `id`:  { id, after, maxKeys }  ->  { id, after, examined, migrated, done, ... } | { id, error: true }
 * { stop: true } (the page was pressed): the slice under way ends where it is and writes nothing more (it answers
 * `yielded: true`); it is asked between a migration's transactions, so the store is never held against the page for
 * longer than one of them.
 */
import { idbMigrateStep } from '../utils/barsIDBMigrate'

let stopped = false
self.onmessage = async (e) => {
  const { id, after, maxKeys, stop } = e.data || {}
  if (stop) { stopped = true; return }
  stopped = false
  let res
  try {
    res = await idbMigrateStep({ after: typeof after === 'string' ? after : '', maxKeys, shouldStop: () => stopped })
  } catch {
    res = { error: true }
  }
  self.postMessage({ id, ...res })
}
