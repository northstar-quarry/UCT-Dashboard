// One test of a table: asked for when `on`, then read again every few seconds until it is done.
import { useCallback, useEffect, useRef, useState } from 'react'
import { TEST_POLL_MS, TEST_URL } from './tableTestModel'

async function call(url, body) {
  const r = await fetch(url, body
    ? { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { credentials: 'include' })
  let j = null
  try { j = await r.json() } catch { /* an answer that is no JSON is a failed read */ }
  if (!r.ok || !j) throw Object.assign(new Error(`table test ${r.status}`), { status: r.status, said: [402, 422].includes(r.status) && typeof j?.detail === 'string' ? j.detail : '' })
  return j
}

export default function useTableTest(spec) {
  const body = JSON.stringify({ spec })
  const [got, setGot] = useState(null)
  const [error, setError] = useState(null)
  const run = useRef(0)
  const start = useCallback(() => {
    const mine = ++run.current
    let missed = 0
    const live = () => run.current === mine
    const step = async (url, send) => {
      try {
        const j = await call(url, send)
        if (!live()) return
        missed = 0; setGot(j); setError(null)
        if (j.state === 'queued' || j.state === 'running') setTimeout(() => { if (live()) step(`${TEST_URL}/${j.key}`) }, TEST_POLL_MS)
      } catch (e) {
        if (!live()) return
        // a deploy can drop one read of a test that is still running: only the third miss in a row is a failure
        if (!send && ++missed < 3) setTimeout(() => { if (live()) step(url) }, TEST_POLL_MS * 2)
        else setError(e)
      }
    }
    setGot(null); setError(null)
    step(TEST_URL, JSON.parse(body))
  }, [body])
  useEffect(() => { start(); return () => { run.current += 1 } }, [start])
  return { got, error, retry: start }
}
