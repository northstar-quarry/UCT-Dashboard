/**
 * Words typed on a day's page before its editor stood there, when the page was left or put away. They go to the day's old boxes
 * (POST /api/j2/calendar/day/<date>/words), stand under the note from then on, and go into it at the next press on "Write".
 *
 * ⛔ Until the server has said yes they stay on this device. Without a connection the request fails, and a phone may end a page that it
 * has put away. It is localStorage because that is written at once, in the moment the page goes. The server keeps a text that comes
 * twice in a row once, so a request whose answer got lost is simply asked again.
 * ⛔ Every entry names the member and the day. Only that member's own session sends it or shows it.
 */
import { safeSetItem } from '../../../lib/persistence/safeStorage'
import { getCurrentAccountId } from './offline/currentAccount'

const KEPT = 'uct.j2.dayWords.'
const unstored = new Map()   // what this browser would not store: it lives as long as the page does
const onTheWay = new Map()   // one request at a time for a day
const readers = new Set()
const tell = () => { for (const fn of [...readers]) fn() }

const keyOf = (account, date) => `${KEPT}${account}.${date}`

function read(key) {
  if (unstored.has(key)) return unstored.get(key)
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

function write(key, words) {
  unstored.delete(key)
  if (words) {
    if (!safeSetItem(key, words)) unstored.set(key, words)
  } else {
    try { localStorage.removeItem(key) } catch { /* then nothing was stored either */ }
  }
  tell()
}

/** Calls `fn` at every change, until the function it returns is called. */
export function watchWords(fn) {
  readers.add(fn)
  return () => { readers.delete(fn) }
}

/** What is still on this device for a day. */
export const wordsLeft = (account, date) => read(keyOf(account, date))

/** Is it on its way to the server right now? */
export const wordsOnTheWay = (account, date) => onTheWay.has(keyOf(account, date))

/** Takes it back into the field. What is on its way stays where it is: else it would stand in the note and under it. */
export function takeWords(account, date) {
  const key = keyOf(account, date)
  const words = onTheWay.has(key) ? '' : read(key)
  if (words) write(key, '')
  return words
}

/** `words` of this device without those that the server has already: it took them, and only its answer got lost.
 *  @param {string[]} [waiting] - the lines that wait in the day's old box for them */
export function notThereYet(words, waiting = []) {
  const mine = words.split('\n').filter((l) => l.trim())
  for (let n = Math.min(waiting.length, mine.length); n > 0; n -= 1) {
    if (mine.slice(0, n).every((l, i) => l.trim() === waiting[waiting.length - n + i])) return mine.slice(n).join('\n')
  }
  return words
}

/** Words that found no editor. Resolves true once the server has them. */
export function leaveWords(account, date, words) {
  const key = keyOf(account, date)
  write(key, [read(key), words].filter(Boolean).join('\n'))
  return sendWords(account, date)
}

async function send(key, date) {
  try {
    let before = null
    for (let words = read(key); words && words !== before; words = read(key)) {
      const res = await fetch(`/api/j2/calendar/day/${date}/words`, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,   // the page may be gone before the answer
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: words }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      // Only what was sent goes: more may have been left meanwhile.
      const now = read(key)
      if (now.startsWith(words)) write(key, now.slice(words.length).replace(/^\n/, ''))
      before = words
    }
    return true
  } catch (e) {
    console.error('[calendar] words for a day were not sent', e)
    return false
  }
}

/** Sends what is left for a day. Resolves true once the server has it. */
export function sendWords(account, date) {
  const key = keyOf(account, date)
  if (onTheWay.has(key)) return onTheWay.get(key)
  if (!read(key) || account !== getCurrentAccountId()) return Promise.resolve(false)
  const asked = send(key, date).finally(() => { onTheWay.delete(key); tell() })
  onTheWay.set(key, asked)
  tell()
  return asked
}

/** Sends what is left for this member, whatever the day. Resolves the days the server has now. */
export async function sendAllWords(account) {
  const mine = keyOf(account, '')
  const keys = [...unstored.keys()]
  try { keys.push(...Object.keys(localStorage)) } catch { /* blocked: then nothing is stored */ }
  const days = [...new Set(keys.filter((k) => k.startsWith(mine)).map((k) => k.slice(mine.length)))]
  const sent = await Promise.all(days.map((d) => sendWords(account, d)))
  return days.filter((_, i) => sent[i])
}
