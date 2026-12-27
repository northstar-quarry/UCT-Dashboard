// The short trail a report carries (Release 2 spec E3, D4): the last pages the member opened and the last requests
// that failed. Two rings of 8, in memory, for this page's life. In the entry chunk: no imports.
//
// ⛔ PATHNAME ONLY. A query string or a fragment can hold what a member searched for or a link's token, so both are
// cut HERE, the moment a path is noted, and never stored. The collector (components/help/reportContext.js) then
// reduces each path (ids and tokens become ":id") before anything leaves the browser.
export const TRAIL_MAX = 8

/** Requests whose failure says nothing about the member's problem: the error reporter's own and the page counter. */
const SKIPPED = ['/api/client-errors', '/api/auth/track']

const pages = []    // { path, at }
const failed = []   // { path, status, at }

const nowSeconds = () => Math.floor(Date.now() / 1000)

/** The pathname of a path, a URL, a URL object or a Request; '' when there is none. Never a query, never a fragment. */
export function pathOnly(input) {
  let raw = ''
  if (typeof input === 'string') raw = input
  else if (input && typeof input.url === 'string') raw = input.url          // a Request
  else if (input && typeof input.href === 'string') raw = input.href        // a URL
  raw = raw.trim()
  if (!raw) return ''
  let path = raw.split(/[?#]/)[0]
  // an absolute or a protocol-relative URL: the origin goes
  const scheme = path.indexOf('://')
  const host = scheme !== -1 ? scheme + 3 : (path.startsWith('//') ? 2 : -1)
  if (host !== -1) {
    const slash = path.indexOf('/', host)
    path = slash === -1 ? '/' : path.slice(slash)
  }
  return path.startsWith('/') ? path.slice(0, 200) : ''
}

function push(ring, row) {
  ring.push(row)
  if (ring.length > TRAIL_MAX) ring.splice(0, ring.length - TRAIL_MAX)
}

/** The member opened a page (Layout's page tracking). The same page twice in a row is one row. */
export function notePage(path) {
  const p = pathOnly(path)
  if (!p) return
  if (pages.length && pages[pages.length - 1].path === p) return
  push(pages, { path: p, at: nowSeconds() })
}

/** A same-origin request came back not ok, or never came back (status 0).
 *  ⛔ The app's own expected refusals are not the member's errors: 401 (signed out), 402 (no paid plan) and 403 (not
 *  theirs to see) are never noted. A member without a plan otherwise carried "1 failed request" on every report. */
export function noteFailedRequest(url, status) {
  const p = pathOnly(url)
  const n = Number(status)
  if (!p || (n > 400 && n < 404) || SKIPPED.some((s) => p === s || p.startsWith(`${s}/`))) return
  push(failed, { path: p, status: Number.isFinite(n) ? Math.trunc(n) : 0, at: nowSeconds() })
}

/** Copies of both rings, oldest first. */
export function readTrail() {
  return { trail: pages.map((r) => ({ ...r })), failed: failed.map((r) => ({ ...r })) }
}

/** An empty trail: the member signed out (context/AuthContext.jsx logout), so where they went is forgotten with
 *  them. Also the tests' seam. */
export function resetTrail() {
  pages.length = 0
  failed.length = 0
}
