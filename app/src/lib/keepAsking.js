// A TIMED REQUEST GOES ON AFTER ANSWERS THAT FAILED (2026-12-29).
//
// SWR (2.4) asks a key again on its `refreshInterval` only while the key holds no error, and App.jsx's SWR_CONFIG gives up
// after three quick tries (35 to 90 s). So a part of the page that got no answer for a few minutes (the member's router, a
// route still warming up after a restart) was never asked for again until the page was loaded again: old numbers, and
// nothing that said so.
//
// Now a timed key that still holds an error is asked at its own pace, once a minute at the most, until an answer clears it;
// then SWR's own timer goes on. Each wait is up to half as long again, at random, so the open pages of all members do not ask
// in the same second. A refusal (4xx, lib/swrRetry.js) is not repeated, nothing is asked while nobody can see the app, and a
// key that nothing shows any more ends by itself (`ask` finds no reader). A key without a timer is as before.
//
// ⭐ (2027-01-01) THE ALERT FEED GOES ON WHERE THE OTHERS STOP (reviews of #7040): its silence looks like no news. After a refusal too: one
// stray 401, 403 or 404 would end the cards, the rings and the notifications until the page is loaded again. And in the desktop app also
// while nobody can see it: Windows shows what goes off while the app is in the tray (hooks/useAlertVoice.js), and that reader's own timer
// asks nothing while the key holds an error, whoever got it.
//
// No hook, and nothing on a render or a press: SWR calls these when an answer or an error has arrived.
import { shouldRetryOnErrorAppWide } from './swrRetry'
import { isDesktopApp } from './desktopBridge'

export const AT_MOST_EVERY_MS = 60_000
/** SWR's name of the alert feed's key, whoever reads it (alerts2/AlertPopHost.jsx, components/AlertBell.jsx, ...). */
const ALERTS = /^@"\/api\/alerts\?/

/** Is asking again of any use? Most fetchers put the status on the error (utils/jsonFetcher.js); the others say it in its words
 *  only ("403", "screener meta 404"). */
const mayPass = (err) => shouldRetryOnErrorAppWide({ status: err?.status ?? Number(String(err?.message ?? '').match(/\b[45]\d\d\b/g)?.at(-1)) })

/**
 * @param {{ ask: (key: string) => void, read: (key: string) => ({ data?: any, error?: any } | undefined),
 *   quick: Function, isVisible?: () => boolean, setTimer?: Function, random?: () => number }} parts
 *   `ask` revalidates one key, `read` is SWR's cache, `quick` its own retry rule (`SWRConfig.defaultValue.onErrorRetry`).
 * @returns {{ onSuccess: Function, onError: Function, onErrorRetry: Function }} for the app's SWR config
 */
export function createKeepAsking({ ask, read, quick, isVisible = () => true, setTimer = (fn, ms) => setTimeout(fn, ms), random = Math.random }) {
  const pace = new Map()      // key -> its interval, from whichever of its readers has one
  const waiting = new Set()
  const slow = new Set()      // asked here and not answered yet: one try a time, no quick ones after it

  const note = (key, config, data) => {
    let every = config?.refreshInterval
    if (typeof every === 'function') { try { every = every(data) } catch { every = 0 } }
    if (every > 0) pace.set(key, every)
  }
  const wait = (key) => {
    waiting.add(key)
    setTimer(() => {
      waiting.delete(key)
      if (!read(key)?.error) return
      // parity:counterpart the phone apps get what goes off while nobody sees them as push messages from the server
      if (!isVisible() && !(ALERTS.test(key) && isDesktopApp())) { wait(key); return }
      slow.add(key)
      ask(key)
    }, Math.max(pace.get(key), AT_MOST_EVERY_MS) * (1 + random() / 2))
  }

  return {
    onSuccess(data, key, config) { note(key, config, data); slow.delete(key) },
    onError(err, key, config) {
      note(key, config, read(key)?.data)
      if (pace.has(key) && !waiting.has(key) && (mayPass(err) || ALERTS.test(key))) wait(key)
    },
    onErrorRetry(err, key, config, again, opts) { if (!slow.has(key)) quick(err, key, config, again, opts) },
  }
}
