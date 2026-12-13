// app/src/pages/screener/indicatorScan/indicatorScanApi.js
//
// ⭐ (2026-12-12, plan item 4 UI) THE DOORS OF A MEMBER'S INDICATOR SCAN (`api/routers/user_definitions.py`):
//   GET    /api/user-definitions/scans            the saved scans, each with its newest nightly list
//   POST   /api/user-definitions/scans            save one condition (refused by name: {gate, why})
//   DELETE /api/user-definitions/scans/{id}
//   POST   /api/user-definitions/scans/run        a JOB (202 {job}); refused by name (400/404/429 {gate, why})
//   GET    /api/user-definitions/scans/run/{job}  queued | running | done {result} | refused {gate, detail}
//
// ⛔ THE SERVER'S SENTENCE IS NEVER REWRITTEN. The only sentences written here are the ones the server cannot
// supply: it never answered, or its answer could not be read.

export const SCANS_URL = '/api/user-definitions/scans'
export const RUN_URL = `${SCANS_URL}/run`

export const POLL_MS = 1000
/** One condition's run: the server's budget is 45 s, plus a queue. Past this the run is reported as lost. */
export const RUN_TIMEOUT_MS = 120_000

const UNREACHABLE = 'The server could not be reached. Check your connection and try again.'

async function readJson(r) {
  try { return await r.json() } catch { return null }
}

/** `{gate, why}` from a refusal body (`detail: {gate, why}` or `detail: "<sentence>"`). */
export function refusalOf(status, body) {
  const d = body && body.detail
  if (d && typeof d === 'object' && (d.gate || d.why)) return { gate: d.gate || null, why: d.why || String(d.gate) }
  if (typeof d === 'string' && d) return { gate: null, why: d }
  if (status === 401) return { gate: 'signed-out', why: 'You are signed out. Sign in to scan with your indicators.' }
  if (status === 402) return { gate: 'plan', why: 'Scanning with your own indicators is part of the paid plan.' }
  return { gate: null, why: `The server answered ${status}.` }
}

async function send(fetcher, url, init) {
  let r
  try {
    r = await fetcher(url, { credentials: 'include', ...init })
  } catch {
    return { ok: false, status: 0, gate: 'network', why: UNREACHABLE }
  }
  const body = await readJson(r)
  if (!r.ok) return { ok: false, status: r.status, ...refusalOf(r.status, body) }
  if (body == null) return { ok: false, status: r.status, gate: null, why: 'The server answered, but its answer could not be read.' }
  return { ok: true, status: r.status, body }
}

const jsonInit = (method, payload) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
})

const defaultFetch = (...a) => globalThis.fetch(...a)

export async function listScans({ fetcher = defaultFetch } = {}) {
  const got = await send(fetcher, SCANS_URL, { method: 'GET' })
  if (!got.ok) return got
  return { ok: true, scans: Array.isArray(got.body.scans) ? got.body.scans : [] }
}

/** Save one condition (`output`, `test`), or several (`conditions: [{output, test}]` joined by `op`). */
export async function saveScan({ defId, output, test, conditions, op, params, name }, { fetcher = defaultFetch } = {}) {
  const many = Array.isArray(conditions) && conditions.length > 1
  const one = Array.isArray(conditions) && conditions.length === 1 ? conditions[0] : { output, test }
  const payload = many ? { def_id: defId, conditions, op: op || 'and' } : { def_id: defId, output: one.output, test: one.test }
  if (params && Object.keys(params).length) payload.params = params
  if (name && name.trim()) payload.name = name.trim().slice(0, 80)
  const got = await send(fetcher, SCANS_URL, jsonInit('POST', payload))
  return got.ok ? { ok: true, scan: got.body.scan } : got
}

export async function deleteScan(scanId, { fetcher = defaultFetch } = {}) {
  const got = await send(fetcher, `${SCANS_URL}/${encodeURIComponent(scanId)}`, { method: 'DELETE' })
  return got.ok ? { ok: true } : got
}

/** The run's universe in the body's words: `{symbols}` or `{list_id}`. */
export function universeBody(universe) {
  if (universe && universe.kind === 'list' && universe.listId) return { list_id: universe.listId }
  return { symbols: (universe && universe.symbols) || [] }
}

export async function submitRun({ defId, output, test, params }, universe, { fetcher = defaultFetch } = {}) {
  const payload = { def_id: defId, output, test, ...universeBody(universe) }
  if (params && Object.keys(params).length) payload.params = params
  const got = await send(fetcher, RUN_URL, jsonInit('POST', payload))
  if (!got.ok) return got
  if (!got.body.job) return { ok: false, status: got.status, gate: null, why: 'The server accepted the run but named no job.' }
  return { ok: true, job: got.body.job }
}

const defaultSleep = (ms) => new Promise((res) => setTimeout(res, ms))

/**
 * Poll one job until it is `done` or `refused`. Returns `{ok: true, job}` with the final job, or
 * `{ok: false, gate, why}` (the poll itself failed, timed out, or was cancelled: `cancelled()` returning true).
 */
export async function pollRun(jobId, { fetcher = defaultFetch, sleep = defaultSleep, intervalMs = POLL_MS,
  timeoutMs = RUN_TIMEOUT_MS, now = () => Date.now(), cancelled = () => false, onState = null } = {}) {
  const started = now()
  for (;;) {
    if (cancelled()) return { ok: false, gate: 'cancelled', why: 'The run was stopped.' }
    const got = await send(fetcher, `${RUN_URL}/${encodeURIComponent(jobId)}`, { method: 'GET' })
    if (!got.ok) return got
    const job = got.body
    if (onState) onState(job.state)
    if (job.state === 'done' || job.state === 'refused') return { ok: true, job }
    if (now() - started > timeoutMs) {
      return { ok: false, gate: 'timeout',
        why: `The run did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again, or run fewer symbols.` }
    }
    await sleep(intervalMs)
  }
}

/**
 * Run every condition, one job at a time (the server runs one of a member's jobs at once), and return
 * `{ok: true, runs: [{result, universe}]}` or the first refusal `{ok: false, index, gate, why}`.
 */
export async function runConditions(items, universe, opts = {}) {
  const runs = []
  for (let i = 0; i < items.length; i += 1) {
    if (opts.onProgress) opts.onProgress(i, items.length)
    const sub = await submitRun(items[i], universe, opts)
    if (!sub.ok) return { ok: false, index: i, gate: sub.gate, why: sub.why, status: sub.status }
    const polled = await pollRun(sub.job, opts)
    if (!polled.ok) return { ok: false, index: i, gate: polled.gate, why: polled.why }
    const job = polled.job
    if (job.state === 'refused') {
      return { ok: false, index: i, gate: job.gate || (job.error ? 'server-error' : null),
        why: job.detail || 'The server refused this run without a reason.' }
    }
    runs.push({ result: job.result || { results: {} }, universe: job.universe || null })
  }
  return { ok: true, runs }
}
