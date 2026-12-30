/**
 * What a public page shows, read once from its address: `{ status, body, error, retry }`.
 *   loading   asked, no answer yet
 *   ok        `body` is the answer
 *   gone      the server has no such page: it answers every link that no longer works with the same 404
 *   failed    anything else (offline, the server is restarting): that says nothing about the link, so the page offers to
 *             ask again instead of calling it gone
 */
import { useEffect, useState } from 'react'

const WAITING = { status: 'loading', body: null, error: null }

export default function usePublicRead(url) {
  const [turn, setTurn] = useState(0)
  const [answer, setAnswer] = useState(null)
  useEffect(() => {
    let alive = true
    const put = (next) => { if (alive) setAnswer({ url, turn, ...next }) }
    fetch(url)
      .then((r) => { if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status }); return r.json() })
      .then((body) => put({ status: 'ok', body, error: null }))
      .catch((error) => put({ status: error?.status === 404 ? 'gone' : 'failed', body: null, error }))
    return () => { alive = false }
  }, [url, turn])
  const { status, body, error } = answer?.url === url && answer.turn === turn ? answer : WAITING
  return { status, body, error, retry: () => setTurn((n) => n + 1) }
}
