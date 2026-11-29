// ── M1 PR4 · VERIFICATION METADATA FOR DATA STEPS (read / query / compute / answer; design §1.5–§1.6, M1-D11) ──────────
//
// DEFINITION ONLY: the data worker's providers (DataProvider.read → { handle, envelope }) are not built here. This turns an
// MD-1 envelope's own fields (source, as_of, fetched_at, freshness, stale, status, coverage) and what the step asked for
// (its date range, the freshness it needs) into the frozen DataVerification (types.js), with its four checks:
//   statusOk         the envelope answered 'ok' ('partial' / 'refused' do not)
//   freshnessMeets   the envelope's freshness is at least the step's need (live > delayed > periodic > historical), not stale
//   rangeCovered     the source covered the asked range (coverage.from ≤ range.from and coverage.to ≥ range.to)
//   rowsMatchHandle  the handle's rowCount equals the rows the envelope says it returned
// ⛔ No values: a DataVerification carries the envelope's metadata, counts and the handle ref — never a row.
// ⛔ No network: pure over what the step already holds.

const FRESH_RANK = Object.freeze({ unavailable: 0, historical: 1, periodic: 2, delayed: 3, live: 4 })
export const FRESHNESS = Object.freeze(Object.keys(FRESH_RANK))
// MD-1 spellings the gateway answers with, onto the frozen DataVerification freshness enum
const FRESH_ALIAS = Object.freeze({ eod: 'periodic', daily: 'periodic', intraday: 'delayed', realtime: 'live', 'real-time': 'live' })

const str = (v) => (v == null ? null : String(v))
const freshOf = (f) => {
  const k = String(f ?? '').toLowerCase()
  return Object.hasOwn(FRESH_RANK, k) ? k : (FRESH_ALIAS[k] || 'unavailable')
}
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null)
const dayOf = (v) => { const s = str(v); return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null }

/**
 * @param {object} envelope   the MD-1 envelope fields (marketdata/client.js): { source, as_of, fetched_at, freshness, stale,
 *                            status, coverage: { from, to } | null, rows?: number }
 * @param {{ range?: { from: string, to: string }, need?: string, handle?: { ref: string, rowCount?: number } }} want
 * @returns {import('./types').DataVerification}
 */
export function dataVerificationOf(envelope, { range = null, need = 'historical', handle = null } = {}) {
  const e = envelope || {}
  const freshness = freshOf(e.freshness)
  const status = ['ok', 'partial', 'refused'].includes(e.status) ? e.status : 'refused'
  const stale = e.stale === true
  const cov = e.coverage && typeof e.coverage === 'object' ? { from: dayOf(e.coverage.from), to: dayOf(e.coverage.to) } : null
  const want = range ? { from: dayOf(range.from), to: dayOf(range.to) } : null
  const rangeCovered = !want || (!!cov && !!cov.from && !!cov.to && !!want.from && !!want.to && cov.from <= want.from && cov.to >= want.to)
  const rowCount = count(handle?.rowCount) ?? count(e.rows) ?? 0
  const envRows = count(e.rows)
  return {
    source: str(e.source) || 'unknown',
    as_of: str(e.as_of),
    fetched_at: str(e.fetched_at) || '',
    freshness,
    stale,
    status,
    coverage: cov,
    ...(want ? { range: { from: want.from, to: want.to } } : {}),
    rowCount,
    handle: str(handle?.ref) || '',
    checks: {
      statusOk: status === 'ok',
      freshnessMeets: !stale && FRESH_RANK[freshness] >= (FRESH_RANK[freshOf(need)] ?? 1) && freshness !== 'unavailable',
      rangeCovered,
      rowsMatchHandle: envRows == null || count(handle?.rowCount) == null || envRows === handle.rowCount,
    },
  }
}

/** All four checks hold. */
export const dataOk = (dv) => !!dv && Object.values(dv.checks || {}).every(Boolean)

/**
 * The fixed label / outcome a data step's verification reads as (PR3 renders it):
 *   refused status / no freshness  → unsupported/data-unavailable
 *   a range the source did not cover → 'data.rangeGap' (refused/data-unavailable for the part not covered)
 *   partial / stale / below the need → 'data.delayed' | 'data.asOf' (the answer is LABELLED, not withheld)
 *   a row count that does not match its handle → 'data.rowsMismatch' (a mismatch, never done)
 */
export function dataTemplateOf(dv) {
  if (!dv) return null
  if (dv.status === 'refused' || dv.freshness === 'unavailable') return 'data.unavailable'
  if (!dv.checks.rowsMatchHandle) return 'data.rowsMismatch'
  if (!dv.checks.rangeCovered) return 'data.rangeGap'
  if (dv.status === 'partial' || dv.stale) return 'data.asOf'
  if (!dv.checks.freshnessMeets) return 'data.delayed'
  return null
}
