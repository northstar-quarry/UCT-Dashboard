// Restore points (Settings > Privacy & data, owner's pick B, 2026-12-06). Automatic snapshots of the member's
// preferences in this browser's storage, keyed by member: at most one a day (taken when Settings opens) plus one
// before every import. Restoring goes through the backup card's own import path (revision check, account-switch
// stop), so a restore point is just a backup the member did not have to download.
export const MAX_POINTS = 7
export const DAY_MS = 24 * 60 * 60 * 1000

export const pointsKey = (uid) => (uid ? `uct-restore-points:${uid}` : null)

export function readPoints(storage, uid) {
  const k = pointsKey(uid)
  if (!k) return []
  try {
    const v = JSON.parse(storage.getItem(k) || '[]')
    return Array.isArray(v) ? v.filter((p) => p && typeof p.at === 'number' && p.prefs && typeof p.prefs === 'object') : []
  } catch { return [] }
}

/** Adds a point unless one was taken within a day (`force` skips that) or the settings did not change. */
export function addPoint(storage, uid, prefs, { now = Date.now(), force = false, label = 'Daily' } = {}) {
  const k = pointsKey(uid)
  if (!k || !prefs || !Object.keys(prefs).length) return false
  const pts = readPoints(storage, uid)
  const last = pts[0]
  if (last && JSON.stringify(last.prefs) === JSON.stringify(prefs)) return false
  if (!force && last && now - last.at < DAY_MS) return false
  try {
    storage.setItem(k, JSON.stringify([{ at: now, label, prefs }, ...pts].slice(0, MAX_POINTS)))
    return true
  } catch { return false }
}
