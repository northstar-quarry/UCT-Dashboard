// "Pick up where you left off" (Lane Y4 / continuity spec X5 §3.4, owner D5 2026-12-20): the newest places the member
// was on from their OTHER devices in the last 12 hours ("On your computer · NVDA 1D chart · 12m ago"), at the top of
// Today. A tap opens that exact view (the chart at that symbol and timeframe, the Wire at that section, the page).
//
// Shown only when there is something new to this device: the server leaves out what this device opened since, and
// "Dismiss" hides the card until a newer place exists (per device, localStorage). Nothing when the member switched
// recording off (Settings > Privacy & data) or the read fails: Today works the same without it.
import { useContext, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import { AuthContext } from '../../context/AuthContext'
import jsonFetcher from '../../utils/jsonFetcher'
import { relativeTime } from '../../lib/presentation/relativeTime'
import { safeInternalPath } from '../../utils/safeInternalPath'
import UIcon from '../../components/ui/UIcon'
import { PLACES_URL, PICKUP_DISMISSED_KEY, PICKUP_ROWS_KEY, placeDeviceId, placesToOffer, placeTitle } from '../../lib/places'
import { titleForPath } from '../../surfaces/pageTitle'
import styles from './Today.module.css'

function readDismissed() {
  try { return Number(localStorage.getItem(PICKUP_DISMISSED_KEY)) || 0 } catch { return 0 }
}

// ⭐ (QA pass 4, 2026-12-21) THE CARD KEEPS ITS ROOM WHILE IT LOADS. It sits above everything on Today and is drawn only
// once its places arrive, so on a member's second device it pushed the whole page down a second or two after the
// page appeared: measured cold on a phone profile, a layout shift of 0.2 from this card alone (0.1 is the "good"
// line). The number of rows it had last time on THIS device (0 to 3, nothing about the member) is kept, and that
// much room is held, empty, until the answer comes. A device that never showed the card holds nothing.
function readRows() {
  try { return Math.max(0, Math.min(3, Number(localStorage.getItem(PICKUP_ROWS_KEY)) || 0)) } catch { return 0 }
}
// A count is written for "no card" too ('0'): the key missing means only that this device has never had an answer.
function writeRows(n) {
  try { localStorage.setItem(PICKUP_ROWS_KEY, String(Math.max(0, Math.min(3, n)))) } catch { /* private mode: no room is held next time */ }
}

// ⭐ (Lane M3, 2026-12-22) THE FIRST LAUNCH ON A DEVICE. With nothing remembered here, no room can be held, and the card
// of a member who uses another device landed above the whole page: measured cold on the live site (phone profile, 4x CPU
// + Fast 4G), Today's layout shift was 0.24 to 0.65, all of it this card (238 px) arriving 0.3 s after the widgets. So
// Today keeps its widgets laid out but unseen until this answer (or Today's cap), and nothing visible moves.
/** True when this device has never had a Pick up answer (Today then waits for it before showing its widgets). */
export function pickUpUnknownHere() {
  try { return localStorage.getItem(PICKUP_ROWS_KEY) === null } catch { return false }
}

// ⛔ (phone UX audit #16, 2026-12-29) NEVER THE SCREEN THE MEMBER IS ALREADY ON. Another device that was last on Today
// gave this card, on Today, a row "Today · On your phone": a tap on it went nowhere. A stored place is this screen
// when it names this page and no view of its own that differs (its `?…` and `#…`, when it has them, are the ones in
// the address now). Pure.
export function isPlaceHere(url, loc) {
  const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(String(url || ''))
  const bare = (p) => String(p || '').replace(/\/+$/, '')
  if (!m || !loc || !bare(m[1]) || bare(m[1]) !== bare(loc.pathname)) return false
  return (!m[2] || m[2] === (loc.search || '')) && (!m[3] || m[3] === (loc.hash || ''))
}

/** `onSettled()`: called once the card knows what it is (answered, failed, or no read to make). */
export default function PickUpCard({ onSettled } = {}) {
  const auth = useContext(AuthContext)
  const navigate = useNavigate()
  const location = useLocation()
  const deviceId = useMemo(() => placeDeviceId(), [])
  const key = auth?.user?.id && deviceId ? `${PLACES_URL}?device_id=${encodeURIComponent(deviceId)}` : null
  // Read on open and on focus (the member comes back to the app after working on the desktop), never polled.
  const { data, error } = useSWR(key, jsonFetcher, { revalidateOnFocus: true, shouldRetryOnError: false })
  const [dismissed, setDismissed] = useState(readDismissed)
  const [held] = useState(readRows)
  // Switched off, the server answers no places (member_places.recent): it is the one authority on that.
  // (left out BEFORE the three newest are taken, so the row it would have had goes to the next place)
  const elsewhere = Array.isArray(data?.places) ? data.places.filter((p) => !isPlaceHere(p?.url, location)) : data?.places
  const places = placesToOffer(elsewhere, dismissed)
  const answered = data !== undefined
  const shown = places.length
  useEffect(() => { if (answered) writeRows(shown) }, [answered, shown])
  const settled = answered || !!error || !key
  useEffect(() => { if (settled) onSettled?.() }, [settled, onSettled])
  // Still loading, and this device drew the card last time: its room, empty. A failed read holds nothing.
  if (!answered && !error && key && held > 0) {
    return <div className={styles.pickUpHold} style={{ '--pickup-rows': held }} aria-hidden="true" data-today-pickup-hold="" />
  }
  if (!places.length) return null

  const dismiss = () => {
    const newest = Math.max(...places.map((p) => Number(p.at) || 0))
    try { localStorage.setItem(PICKUP_DISMISSED_KEY, String(newest)) } catch { /* private mode: this view only */ }
    setDismissed(newest)
  }

  return (
    <section className={`${styles.card} ${styles.pickUp}`} data-today-pickup="" aria-labelledby="today-pickup">
      <header className={styles.cardHead}>
        <h2 id="today-pickup" className={styles.cardTitle}>
          <UIcon name="clock" size={15} />
          <span>Pick up where you left off</span>
        </h2>
        <button type="button" className={styles.open} onClick={dismiss} aria-label="Dismiss pick up where you left off">
          Dismiss
        </button>
      </header>
      <div className={styles.cardBody}>
        <ul className={styles.list}>
          {places.map((p) => {
            const to = safeInternalPath(p.url, window.location.origin)
            return (
              <li key={`${p.url}|${p.at}`}>
                <button type="button" className={styles.row} disabled={!to} data-pickup-url={p.url}
                  onClick={() => to && navigate(to)}>
                  <span className={styles.rowMain}>
                    {/* placeTitle: a place stored under the site's own name ("UCT Intelligence: Coming soon") reads as its page */}
                    <span className={styles.rowTitle}>{placeTitle(p, titleForPath)}</span>
                    <span className={styles.rowSub}>On {p.device_label}</span>
                  </span>
                  <span className={styles.rowMeta}>{relativeTime(p.at)}</span>
                  <UIcon name="chevronRight" size={14} gold={false} />
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}
