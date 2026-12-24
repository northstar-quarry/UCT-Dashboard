// What leaves the report panel, and what waits to (Release 3 spec B6, B7; rulings R3-3, R3-8). In the panel's chunk.
//   sendReport      one POST of the words. Never throws.
//   the picture     uploaded AFTER the words have answered, under the report's first message. It outlives the panel:
//                   an upload still running when the panel closes keeps going, and the receipt shows how it went.
//   the queue       a report sent while the browser is offline waits here, in memory, and goes when it is back.
//   the options     what the server lets the panel do about pictures, asked once for the page session.
//
// ⛔ NOTHING HERE IS WRITTEN TO STORAGE. A report waiting offline is lost on a reload, words and picture: drafts are
//    never written to disk (reportDraft.js), and a picture of a page is the last thing to leave on a shared computer.
// ⛔ THE BYTES UPLOADED ARE THE FLATTENED PICTURE AND NOTHING ELSE (`picture.flat`, shot/shotEncode.js
//    flattenPicture): a "Hide" box is black pixels in the file. The picture before the boxes never reaches this file.
// ⛔ ONE TOKEN PER EXACT TEXT, the same on every try (reportDraft.js tokenFor): the server answers a repeat with the
//    first report, so a report that waited, or whose answer was lost, never arrives twice.
// ⛔ ONE MEMBER'S. When another member takes the page (clearOutbox) the `era` goes up. Every road out of here reads
//    it back after each wait and BEFORE anything more leaves the page: a picture is never uploaded, and a report
//    is never put in the queue, for a member who has gone (Release 3 fix, finding 6).
import { TOO_MANY_LINE, refusalLine } from '../../lib/supportLimits'
import { PICTURES_OFF, SEND_FAILED, receiptWords } from './reportCopy'

export const REPORTS_URL = '/api/auth/reports'
export const OPTIONS_URL = '/api/auth/reports/options'
/** While a report waits: tried again this often, this many times at most. */
export const RETRY_MS = 30000
export const MAX_TRIES = 20

const part = (v) => encodeURIComponent(String(v))
/** Where a report's picture goes: under the report's first message. `hidden`: the member's amounts are hidden in
 *  it. `source`: 'page' (a picture of the page) or 'chosen' (a file the member chose). */
export const pictureUrl = (ticketId, messageId, { hidden = false, source = 'page' } = {}) =>
  `/api/auth/tickets/${part(ticketId)}/messages/${part(messageId)}/attachments?report=1&hidden=${hidden ? 1 : 0}&source=${source === 'chosen' ? 'chosen' : 'page'}`

/** Goes up when everything is dropped (clearOutbox). What was started in an earlier era belongs to nobody here. */
let era = 0

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false
/** The browser says it has no connection. */
export const isOffline = () => !isOnline()

/**
 * One POST of one report's words. Resolves { receipt } when it was sent and { line } (why not) when it was not; it
 * never throws. `again: true` beside the line: there was no answer, or the server was not ready (5xx), so the same
 * send is worth trying later; a refusal (too long, too many) is not.
 * `created: false` in the answer is the server saying "this one I already have" (a retry after a lost answer): the
 * same report, and as true a receipt as the first.
 */
export async function sendReport({ kind, message, token, context }) {
  let res = null
  try {
    res = await fetch(REPORTS_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, message, token, context }),
    })
  } catch { res = null }
  if (res && res.ok) {
    let body = null
    try { body = await res.json() } catch { /* sent all the same */ }
    return { receipt: { kind, no: body?.public_no, words: receiptWords(message), id: body?.id ?? null, messageId: body?.message_id ?? null } }
  }
  if (!res || res.status >= 500) return { line: SEND_FAILED, again: true }
  const line = res.status === 429 ? TOO_MANY_LINE : await refusalLine(res)
  return { line: line || SEND_FAILED }
}

// ── the picture's upload ────────────────────────────────────────────────────────────────────────────────────────
// key -> { state: 'sending' | 'sent' | 'failed', extra, picture, id, messageId, listeners, ctrl, attended }
// The key is the report's own token; a receipt whose report went with a picture carries it as `upload`.
// `attended`: a panel is there to show how it went and to offer another try. True from the start when a panel is
// open as the upload starts (it has not had the time to follow it yet, and a picture can fail at once), true while
// one follows it (watchUpload), false once the panel has closed on it (releaseUpload).
const uploads = new Map()
/** Is a panel open? Each one follows the queue for as long as it is on the page (ReportPanel.jsx, onOutbox). */
const panelOpen = () => watchers.size > 0

const tell = (listeners, event) => { for (const fn of [...listeners]) { try { fn(event) } catch { /* a listener's own trouble */ } } }

/** What a panel is told about an upload: a new object only when something changed (a panel reads it as a snapshot). */
function changed(rec) {
  rec.snap = Object.freeze({ state: rec.state, extra: rec.extra, canRetry: rec.state === 'failed' && !!rec.picture })
  tell(rec.listeners)
}

async function runUpload(key, rec) {
  const mine = era
  rec.state = 'sending'
  rec.extra = ''
  changed(rec)
  let ok = false
  let extra = ''
  let off = false                                    // the server's switch is off: another try would be refused too
  try {
    const blob = await rec.picture.flat
    // dropped while the picture was being flattened (another member, or the panel let it go): nothing is sent
    if (mine !== era || uploads.get(key) !== rec || !rec.picture) return
    if (blob && rec.id && rec.messageId) {
      const body = new FormData()
      body.append('file', blob, blob.type === 'image/jpeg' ? 'picture.jpg' : 'picture.webp')
      rec.ctrl = typeof AbortController === 'function' ? new AbortController() : null
      const res = await fetch(pictureUrl(rec.id, rec.messageId, rec.picture), {
        method: 'POST', credentials: 'same-origin', body, signal: rec.ctrl?.signal,
      })
      ok = !!res && res.ok
      off = !ok && !!res && res.status === 403
      if (off) extra = PICTURES_OFF
      else if (!ok && res) extra = res.status === 429 ? TOO_MANY_LINE : await refusalLine(res)
    }
  } catch { ok = false }
  if (mine !== era || uploads.get(key) !== rec) return   // dropped meanwhile (another member, or the panel let it go)
  rec.state = ok ? 'sent' : 'failed'
  rec.extra = extra
  // sent, or failed with no panel there to offer another try: the picture is dropped (it lives in memory only)
  if (ok || off || !rec.attended) rec.picture = null
  changed(rec)
}

/** The words have answered: the picture goes under the report's first message. `picture`: { flat, hidden, source }. */
export function startUpload(key, receipt, picture) {
  if (!key || !picture) return
  const rec = {
    state: 'sending', extra: '', picture, id: receipt?.id, messageId: receipt?.messageId, listeners: new Set(), ctrl: null, snap: null,
    attended: panelOpen(),
  }
  uploads.set(key, rec)
  runUpload(key, rec)
}

/** How a report's picture is doing: { state, extra, canRetry }, or null when it had none (or it has been let go).
 *  `extra` is what the server said when it refused it ('' otherwise). */
export function uploadState(key) {
  const rec = key ? uploads.get(key) : null
  return rec ? rec.snap : null
}

/** `fn()` whenever that picture's state changes. Returns the function that stops it. */
export function watchUpload(key, fn) {
  const rec = key ? uploads.get(key) : null
  if (!rec) return () => {}
  rec.listeners.add(fn)
  rec.attended = true
  return () => { rec.listeners.delete(fn) }
}

/** "Try the picture again": the same upload once more. The server answers a repeat with the first picture, so a
 *  report never carries two; the words are never sent again by it. */
export function retryUpload(key) {
  const rec = key ? uploads.get(key) : null
  if (rec && rec.state === 'failed' && rec.picture) runUpload(key, rec)
}

/**
 * The panel that showed this picture's state has closed. A picture that failed is dropped (the report stays sent).
 * One still uploading keeps going: `keep()` is called so its receipt is shown again on the next open (R3-8).
 * Decided a turn later: a panel that is only being re-mounted is still there and nothing is let go.
 */
export function releaseUpload(key, keep) {
  setTimeout(() => {
    const rec = uploads.get(key)
    if (!rec || rec.listeners.size) return
    if (rec.state === 'sending') { rec.attended = false; keep?.(); return }
    uploads.delete(key)
    rec.picture = null
  }, 0)
}

// ── the offline queue ───────────────────────────────────────────────────────────────────────────────────────────
// kind -> { kind, message, token, context, picture, tries, flying, settle }
const queue = new Map()
const watchers = new Set()
let timer = 0

/** Desktop browsers ask before leaving while a report waits (phones give no such prompt). */
function askBeforeLeaving(e) {
  e.preventDefault()
  e.returnValue = ''
}

function arm() {
  if (!queue.size || timer || typeof window === 'undefined') return
  timer = setInterval(tryAll, RETRY_MS)
  window.addEventListener('online', tryAll)
  window.addEventListener('beforeunload', askBeforeLeaving)
}
function disarm() {
  if (queue.size || !timer || typeof window === 'undefined') return
  clearInterval(timer)
  timer = 0
  window.removeEventListener('online', tryAll)
  window.removeEventListener('beforeunload', askBeforeLeaving)
}

/**
 * The words, then (once they have answered) the picture. Never throws.
 * `waitWith`: the settler made when the member pressed Send (reportDraft.js sendSettler). With it, a send that
 * failed because the connection went is put in the queue on the same token and the answer is { queued: true }.
 * ⛔ A change of member while the words were out ends it there: { gone: true }, and nothing more leaves the page:
 * no picture is uploaded and nothing is queued. (The settler is made on the press for the same reason: one made
 * after the wait would belong to whoever is on the page by then.)
 */
export async function deliver({ kind, message, token, context, picture = null }, { waitWith = null } = {}) {
  const mine = era
  const result = await sendReport({ kind, message, token, context })
  if (mine !== era) return { gone: true }
  if (result.receipt && picture) {
    result.receipt.upload = token
    startUpload(token, result.receipt, picture)
  } else if (!result.receipt && result.again && waitWith && isOffline()) {
    queueReport({ kind, message, token, context, picture }, waitWith)
    return { queued: true }
  }
  return result
}

async function attempt(entry) {
  if (entry.flying || queue.get(entry.kind) !== entry) return
  entry.flying = true
  entry.tries += 1
  tell(watchers)
  const result = await deliver(entry)
  entry.flying = false
  // the queue was emptied while it flew (another member: deliver has sent no picture), or a newer report of this
  // kind took its place: it belongs to nobody here
  if (result.gone || queue.get(entry.kind) !== entry) return
  if (result.receipt || !result.again || entry.tries >= MAX_TRIES) {
    const settled = result.receipt ? result : { line: result.line || SEND_FAILED }
    queue.delete(entry.kind)
    disarm()
    entry.settle?.(settled)
    // a panel that is open on this kind shows the answer itself (the receipt, or why it was given up)
    tell(watchers, { kind: entry.kind, result: settled })
    return
  }
  tell(watchers)
}

function tryAll() {
  if (!isOnline()) return
  for (const entry of [...queue.values()]) attempt(entry)
}

/**
 * This report waits until the browser is online again: { kind, message, token, context, picture }.
 * `settle(result)` is called once, when it has gone ({ receipt }) or when it is given up ({ line }).
 */
export function queueReport(entry, settle) {
  queue.set(entry.kind, { ...entry, tries: 0, flying: false, settle })
  arm()
  tell(watchers)
}

/** This kind's report that is waiting to be sent, or null. `flying`: a try is on its way right now. */
export const waitingReport = (kind) => queue.get(kind) || null

/** "Edit": takes the waiting report back out of the queue (null when there is none, or a try is on its way). */
export function takeBack(kind) {
  const entry = queue.get(kind)
  if (!entry || entry.flying) return null
  queue.delete(kind)
  disarm()
  tell(watchers)
  return entry
}

/** `fn(event)` whenever the queue changes. `event` is { kind, result } when a waiting report has just gone or been
 *  given up, and undefined otherwise. Returns the function that stops it. */
export function onOutbox(fn) {
  watchers.add(fn)
  return () => { watchers.delete(fn) }
}

/** Another member is on the page, or nobody is: nothing waits and no picture is on its way (reportDraft.js
 *  resetDrafts calls this). */
export function clearOutbox() {
  era += 1
  for (const entry of queue.values()) entry.picture = null    // a panel may still hold the entry: not its picture
  queue.clear()
  disarm()
  for (const rec of uploads.values()) {
    try { rec.ctrl?.abort() } catch { /* already done */ }
    rec.picture = null
  }
  uploads.clear()
  tell(watchers)
}

// ── what the server lets the panel do about pictures (ruling R3-3) ──────────────────────────────────────────────
let setting = ''      // 'auto' | 'button' | 'off' once the server has answered
let asking = null

/** The server's answer, or '' while there is none (not asked yet, not answered yet, or it failed): the panel then
 *  offers the button and never takes a picture by itself. */
export const pictureSetting = () => setting

/**
 * Asks the server once and keeps the answer for the page session. Resolves the answer ('' when it failed: the next
 * call asks again). Never rejects. ⛔ Asked by the panel's own lazy code, never through a poll the entry runs.
 */
export function askOptions() {
  if (setting) return Promise.resolve(setting)
  if (!asking) {
    asking = (async () => {
      try {
        const res = await fetch(OPTIONS_URL, { credentials: 'same-origin' })
        if (!res || !res.ok) return ''
        const body = await res.json()
        const value = body?.picture
        // a word this build does not know reads as the careful one
        setting = value === 'auto' || value === 'off' ? value : 'button'
        return setting
      } catch { return '' } finally { asking = null }
    })()
  }
  return asking
}

/** Tests only: forget the server's answer. */
export function resetOptions() {
  setting = ''
  asking = null
}
