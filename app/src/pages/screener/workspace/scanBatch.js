// How a board asks for its screens: the ones asked in the same moment (the page opening, the 15 second
// refresh) go out as ONE request, and two widgets on the same screen share one answer. One screen on
// its own is the plain scan the page has always sent. The questions about a list go the same way (analysis/askAbout.js).
import { askScan } from '../hooks/useScreenerScan'

// The server's own limit (query.SCAN_BATCH_MAX); tests/test_screener_scan_batch.py holds the two together.
export const BATCH_MAX = 12

const failure = (status, detail) => Object.assign(new Error(detail || `scan ${status}`), { status })

async function askTogether(specs) {
  const r = await fetch('/api/screener/scan/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ specs }),
  })
  if (!r.ok) throw failure(r.status)
  const { scans } = await r.json()
  if (!Array.isArray(scans) || scans.length !== specs.length) throw failure(500, 'scan answers do not match')
  return scans
}

export function createScanBatcher({ one = askScan, many = askTogether, max = BATCH_MAX } = {}) {
  let waiting = new Map() // spec, as text -> { spec, asks: [{ resolve, reject }] }
  const settle = (group, how, value) => group.asks.forEach(a => a[how](value))
  const send = async groups => {
    if (one && groups.length === 1) {
      try { settle(groups[0], 'resolve', await one(groups[0].spec)) } catch (e) { settle(groups[0], 'reject', e) }
      return
    }
    try {
      const scans = await many(groups.map(g => g.spec))
      // "… failed" is the server's word for its own fault; anything else is about that one screen.
      groups.forEach((g, i) => (scans[i]?.error ? settle(g, 'reject', failure(/ failed$/.test(scans[i].error) ? 500 : 400, scans[i].error)) : settle(g, 'resolve', scans[i])))
    } catch (e) { groups.forEach(g => settle(g, 'reject', e)) }
  }
  const flush = () => {
    const groups = [...waiting.values()]
    waiting = new Map()
    for (let i = 0; i < groups.length; i += max) send(groups.slice(i, i + max))
  }
  const ask = spec => new Promise((resolve, reject) => {
    if (!waiting.size) setTimeout(flush, 0)
    const key = JSON.stringify(spec)
    if (!waiting.has(key)) waiting.set(key, { spec, asks: [] })
    waiting.get(key).asks.push({ resolve, reject })
  })
  return Object.assign(ask, { kept: new Map() }) // the last answers, for every list that asks here (useScreenerScan)
}
