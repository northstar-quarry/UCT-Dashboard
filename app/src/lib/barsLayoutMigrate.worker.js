/**
 * barsLayoutMigrate.worker.js: runs one slice of the bar store's layout 1 -> 2 walk off the main thread (the old
 * record's structured clone is paid here; see barsLayoutMigrate.js for when, utils/barsIDBMigrate.js `idbMigrateKey` for what).
 *
 * Protocol, correlated by `id`:  { id, after, maxKeys }  ->  { id, after, examined, migrated, done } | { id, error: true }
 */
import { idbMigrateStep } from '../utils/barsIDBMigrate'

self.onmessage = async (e) => {
  const { id, after, maxKeys } = e.data || {}
  let res
  try {
    res = await idbMigrateStep({ after: typeof after === 'string' ? after : '', maxKeys })
  } catch {
    res = { error: true }
  }
  self.postMessage({ id, ...res })
}
