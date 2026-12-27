// Test helper (imported by the help tests only): a stand-in for the member's side of the support routes, as a fetch
// that keeps state. What a test posts changes what the next read returns, the way the server's does.
//   const s = supportServer({ tickets: [...], threads: { t1: { ticket, messages } }, atts: { t1: [...] },
//                             recordings: { t1: { id, url, seconds, amounts_hidden, message_id } } })
//   s.calls                       every request: { method, url, body }
//   s.fail['POST /api/...'] = { status: 500, body: {...} }   that request is refused until the entry is deleted
//   s.hold('GET /api/auth/tickets')   that request waits; the function returned lets it go
//   s.uploads                     every picture posted under a message: { ticket, message, name }
//   s.replyTime = { median_minutes, sample }   what the reply-time route answers (null: no figure yet)
import { vi } from 'vitest'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export function supportServer({ tickets = [], threads = {}, atts = {}, recordings = {} } = {}) {
  const s = { tickets, threads, atts, recordings, calls: [], fail: {}, held: {}, uploads: [], replyTime: null }
  s.hold = (key) => {
    let go
    s.held[key] = new Promise((resolve) => { go = resolve })
    return () => { delete s.held[key]; go() }
  }
  s.posts = (re) => s.calls.filter((c) => c.method === 'POST' && re.test(c.url))
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    s.calls.push({ method, url, body })
    const key = `${method} ${url}`
    if (s.held[key]) await s.held[key]
    const refused = s.fail[key]
    if (refused) return json(refused.body || {}, refused.status)
    if (url === '/api/auth/tickets' && method === 'GET') return json(s.tickets)
    let m = url.match(/^\/api\/auth\/tickets\/([^/]+)$/)
    if (m && method === 'GET') return s.threads[m[1]] ? json(s.threads[m[1]]) : json({ detail: 'Not found' }, 404)
    if (url === '/api/auth/support/response-time' && method === 'GET') return json(s.replyTime || { median_minutes: null, sample: 0 })
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/attachments$/)
    if (m) return json({ attachments: s.atts[m[1]] || [] })
    // a picture under a message: kept, and shown by the next read of the conversation's pictures
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/messages\/([^/]+)\/attachments$/)
    if (m && method === 'POST') {
      const file = body && typeof body.get === 'function' ? body.get('file') : null
      const name = file?.name || 'picture.png'
      const id = `a${s.uploads.length + 1}`
      s.uploads.push({ ticket: m[1], message: m[2], name })
      ;(s.atts[m[1]] ||= []).push({ id, message_id: m[2], url: `/api/auth/attachments/${id}`, filename: name })
      return json({ id, filename: name })
    }
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/recording$/)
    if (m && method === 'GET') return json({ recording: s.recordings[m[1]] || null })
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/messages$/)
    if (m && method === 'POST') {
      const t = s.threads[m[1]]
      const id = `m${t.messages.length + 1}`
      t.messages.push({ id, sender_role: 'member', message: body.message, created_at: '2026-12-25 12:00:00' })
      // a reply to a closed conversation reopens it
      if (t.ticket.status === 'resolved') Object.assign(t.ticket, { status: 'open', status_word: 'Reopened', resolved_by: null, fix_confirmed: false })
      return json({ id })
    }
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/fix-confirmed$/)
    if (m && method === 'POST') { s.threads[m[1]].ticket.fix_confirmed = true; return json({ ok: true }) }
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/resolve$/)
    if (m && method === 'POST') {
      Object.assign(s.threads[m[1]].ticket, { status: 'resolved', resolved_by: 'member', status_word: 'Closed' })
      return json({ ok: true })
    }
    m = url.match(/^\/api\/auth\/tickets\/([^/]+)\/rating$/)
    if (m && method === 'POST') { s.threads[m[1]].ticket.rating = body.rating; return json({ ok: true }) }
    return json({ detail: 'Not found' }, 404)
  })
  return s
}

/** A window whose pointer is a mouse (Enter sends a reply) or a finger (Enter is a new line). */
const real = typeof window !== 'undefined' ? window.matchMedia : undefined
export function pointer(fine) {
  window.matchMedia = (q) => ({
    matches: q === '(pointer: fine)' ? fine : false,
    media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  })
}
export function restorePointer() { window.matchMedia = real }
