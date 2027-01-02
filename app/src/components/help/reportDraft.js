// The report panel's drafts (Release 2 spec B3): per kind, the member's unsent words, the token a send of them
// carries, a send that has not answered yet, and the receipt of one that answered after its panel had closed.
// In memory, in the panel's lazy chunk, for this page's life.
//
// ⛔ NEVER WRITTEN TO STORAGE: a report can name a position or a mistake, and unsent words do not belong on a disk.
// ⛔ A TOKEN STANDS FOR ONE EXACT TEXT. The server answers a repeat of (member, token) with the first report, so a
//    send whose answer was lost, pressed again unchanged, is still one report. It stores a SECOND report when the
//    same token arrives with other words, so each token is kept WITH the words it was sent with: it is reused only
//    for words that are byte for byte those, and any other words get a token of their own (tokenFor).
// ⛔ EVERYTHING HERE BELONGS TO ONE MEMBER. Another member on the page, or a sign-out, drops all of it (resetDrafts):
//    the host calls it when the member changes (HelpHost.jsx) and the sign-out says so on the window (below).
//    A report waiting to be sent and a picture still uploading go with them (reportOutbox.js clearOutbox), and so
//    does the picture an open panel holds, with its boxes (pictureKeeper.js dropPictures).
import { addReloadCheck } from '../../lib/reloadHolds'
import { dropPictures } from './pictureKeeper'
import { dropRecordings } from './recording/recordingKeeper'
import { clearOutbox } from './reportOutbox'

const drafts = new Map()    // kind -> { text, sent: Map(words -> their token), line: why the last send of it failed,
                            //           pictureRemoved: the member took the automatic picture off,
                            //           untyped: the text is what a panel was opened with, and nobody typed over it }
const flights = new Map()   // kind -> the promise of a send that has not answered yet
let unseen = []             // receipts of sends that answered with no panel there to show them, oldest first
let epoch = 0               // goes up when everything is dropped: a send still out then belongs to nobody here
const replies = new Map()   // conversation id -> the reply the member was writing in the panel (Conversations.jsx)
// the page never reloads itself over these (lib/quietReload.js), the panel open or closed
addReloadCheck(() => (flights.size || replies.size || [...drafts.values()].some((d) => d.text && !d.untyped) ? 'a report not sent yet' : null))

/** context/AuthContext.jsx fires this on the window as a member signs out. It is in the entry and may not import this
 *  file, so it spells the name out; AuthContext.reportPanel.test.jsx holds the two equal. */
export const SIGNED_OUT_EVENT = 'uct:signed-out'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'

/** 32 characters of [A-Za-z0-9_-] (the server takes 16 to 64). */
export function newToken() {
  const bytes = new Uint8Array(32)
  let random = false
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
      random = true
    }
  } catch { random = false }
  if (!random) for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  let out = ''
  for (const b of bytes) out += ALPHABET[b & 63]
  return out
}

function entry(kind) {
  let d = drafts.get(kind)
  if (!d) {
    d = { text: '', sent: new Map(), line: '', pictureRemoved: false }
    drafts.set(kind, d)
  }
  return d
}

/** The draft for a kind: { text, line }, or null when nothing was written and nothing was sent. `line` is why its
 *  last send failed ('' when it has not): a panel that was closed when the answer came says it on opening. */
export function getDraft(kind) {
  const d = drafts.get(kind)
  return d ? { text: d.text, line: d.line } : null
}

/** Keep the member's words as they type. `prefill` is what the panel was opened with (startText reads it back). */
export function setDraft(kind, text, prefill) {
  const d = entry(kind)
  d.text = typeof text === 'string' ? text : ''
  d.untyped = false
  if (typeof prefill === 'string') d.prefill = prefill
}

/**
 * What the box holds when the panel opens. A draft is the member's own words and is never dropped. A prefill says what
 * this panel was opened about (a Discord report's number, what Create Indicator was asked) and is not dropped either:
 * when the draft was written under a DIFFERENT prefill and does not already begin with this one, this prefill leads
 * and the draft follows after a blank line. Opened again from the same door, the draft is as the member left it, even
 * if they took the prefill out.
 */
export function startText(kind, prefill) {
  const p = typeof prefill === 'string' ? prefill : ''
  const d = drafts.get(kind)
  const words = d && typeof d.text === 'string' ? d.text : ''
  if (!words) return p
  if (!p || d.prefill === p || words.startsWith(p.trimEnd())) return words
  return p.trimEnd() + '\n\n' + words
}

/**
 * The member changed what kind this is (the panel's switch): their words go with them. `words` is what the box
 * holds (a prefill nobody typed over is in no draft yet). Nothing moves when there are no words, or when the kind
 * they chose already holds words of its own or a send that has not answered: then each kind keeps its own, and the
 * switch shows the other one's. True when the words moved.
 *
 * What a panel was opened with and nobody typed over (`untyped`) is held for THIS panel only, under whichever kind
 * it is showing: coming back to a kind shows what it showed, and when the panel closes it is forgotten
 * (dropUntyped), so it never turns up later as a draft the member did not write.
 */
export function carryDraft(from, to, words) {
  const a = drafts.get(from)
  const text = typeof words === 'string' ? words : a?.text || ''
  if (!text.trim() || from === to) return false
  const theirs = Boolean(a && a.text && !a.untyped)     // false: the box holds what the panel was opened with
  const b = drafts.get(to)
  if ((b && b.text) || flights.has(to)) {
    if (!theirs) {
      const kept = entry(from)
      kept.text = text
      kept.untyped = true
    }
    return false
  }
  const d = entry(to)
  d.text = text
  d.untyped = !theirs
  if (a && typeof a.prefill === 'string') d.prefill = a.prefill
  if (a) {
    a.text = ''
    a.untyped = false
    a.line = ''                // why its last send failed went with the words: this kind opens clean
  }
  return true
}

/** The panel has closed: what it was opened with, where nobody typed over it, is not a draft (carryDraft). A kind
 *  whose send has not answered keeps everything. */
export function dropUntyped() {
  for (const [kind, d] of drafts) {
    if (!d.untyped || flights.has(kind)) continue
    if (d.sent.size || d.pictureRemoved) { d.text = ''; d.untyped = false } else drafts.delete(kind)
  }
}

/** The member took the automatic picture off this kind's report (Release 3 spec B3): for as long as the draft lives,
 *  reopening the panel does not take another one by itself. A sent report's draft is gone, and this with it. */
export const pictureRemoved = (kind) => drafts.get(kind)?.pictureRemoved === true
export function setPictureRemoved(kind, removed) {
  if (removed !== true && !drafts.has(kind)) return
  entry(kind).pictureRemoved = removed === true
}

/** How many attempts' tokens one draft keeps (the oldest goes first). */
const SENT_MAX = 16

/** The token a send of exactly `text` carries: the one these same words went out with before (a retry is the same
 *  report, also after an edit that was undone), and a new one for any other words (a token never stands for two
 *  texts). */
export function tokenFor(kind, text) {
  const { sent } = entry(kind)
  let token = sent.get(text)
  if (!token) {
    token = newToken()
    if (sent.size >= SENT_MAX) sent.delete(sent.keys().next().value)
    sent.set(text, token)
  }
  return token
}

/** After a successful send: the words and the token go, so the next report is a new one. */
export function clearDraft(kind) {
  drafts.delete(kind)
}

// ── a send outlives the panel that started it ───────────────────────────────────────────────────────────────────

/** A send has answered: a sent report clears its draft and its receipt waits in line; one that failed leaves the
 *  words where they were, with why. */
function settle(kind, result) {
  if (result?.receipt) {
    drafts.delete(kind)
    unseen.push(result.receipt)
  } else if (drafts.has(kind)) {
    drafts.get(kind).line = result?.line || ''
  }
}

/**
 * For a report that waits to be sent (reportOutbox.js, offline): the function the queue calls with the answer when
 * it has finally gone, or when it gives up. It does what a send's own answer does, panel or no panel, and nothing at
 * all when the member it belonged to has gone meanwhile.
 */
export function sendSettler(kind) {
  const mine = epoch
  return (result) => { if (mine === epoch) settle(kind, result) }
}

/**
 * Starts this kind's send and keeps it until it answers. `run()` resolves to { receipt } when the report was sent
 * and to { line } (why not) when it was not; the promise returned resolves to the same.
 * A sent report clears its draft HERE, panel or no panel, and its receipt waits in line until a panel shows it
 * (seenReceipt): the member who closed the panel while it was sending still gets their number. One that failed
 * leaves the words where they were, with why.
 */
export function startSend(kind, run) {
  const mine = epoch
  entry(kind).line = ''
  let out
  try { out = Promise.resolve(run()) } catch { out = Promise.resolve({ line: '' }) }   // the request leaves on the press
  const flight = out.then(null, () => ({ line: '' })).then((result) => {
    if (mine !== epoch) return {}                       // the member it belonged to has gone: nothing is kept
    if (flights.get(kind) === flight) flights.delete(kind)
    settle(kind, result)
    return result || {}
  })
  flights.set(kind, flight)
  return flight
}

/** This kind's send that has not answered yet, or null. A panel that opens meanwhile waits for it: it never sends
 *  the same words a second time. */
export const sendInFlight = (kind) => flights.get(kind) || null

/** The oldest receipt no panel has shown, or null. Reading it leaves it there (a render may run twice). */
export const unseenReceipt = () => unseen[0] || null

/** A panel is showing this receipt: it is not kept for the next one. */
export function seenReceipt(receipt) {
  unseen = unseen.filter((r) => r !== receipt)
}

/** A receipt a panel was showing goes back in line: its picture was still uploading when the panel closed, and the
 *  next panel to open shows how that went (ruling R3-8). */
export function keepReceipt(receipt) {
  if (receipt && !unseen.includes(receipt)) unseen.push(receipt)
}

/** The reply a member was writing to one of their conversations, kept while the panel is closed ('' when none). */
export const replyDraft = (id) => replies.get(String(id)) || ''
export function setReplyDraft(id, text) {
  if (typeof text === 'string' && text) replies.set(String(id), text)
  else replies.delete(String(id))
}

/** Another member is on the page, or nobody is: every draft, every receipt and every send still out is dropped,
 *  and with them a report waiting to be sent, a picture or a recording still uploading, and the picture and the
 *  recording an open panel holds (a tab that is being recorded stops being recorded). */
export function resetDrafts() {
  drafts.clear()
  flights.clear()
  replies.clear()
  unseen = []
  epoch += 1
  clearOutbox()
  dropPictures()
  dropRecordings()
}

if (typeof window !== 'undefined') window.addEventListener(SIGNED_OUT_EVENT, resetDrafts)
