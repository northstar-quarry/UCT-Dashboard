// "Pick up where you left off" (Lane Y4 / continuity spec X5 §3.4, owner D5 2026-12-20): the newest places the member
// was on from their OTHER devices in the last 12 hours ("On your computer · NVDA 1D chart · 12m ago"), at the top of
// Today. A tap opens that exact view (the chart at that symbol and timeframe, the Wire at that section, the page).
//
// Shown only when there is something new to this device: the server leaves out what this device opened since, and
// "Dismiss" hides the card until a newer place exists (per device, localStorage). Nothing when the member switched
// recording off (Settings > Privacy & data) or the read fails: Today works the same without it.
import { useContext, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import { AuthContext } from '../../context/AuthContext'
import jsonFetcher from '../../utils/jsonFetcher'
import { timeAgoShort } from '../../utils/timeAgo'
import { safeInternalPath } from '../../utils/safeInternalPath'
import UIcon from '../../components/ui/UIcon'
import { PLACES_URL, PICKUP_DISMISSED_KEY, placeDeviceId, placesToOffer } from '../../lib/places'
import styles from './Today.module.css'

function readDismissed() {
  try { return Number(localStorage.getItem(PICKUP_DISMISSED_KEY)) || 0 } catch { return 0 }
}

const ago = (at) => { const t = timeAgoShort(at); return t && t !== 'now' ? `${t} ago` : t }

export default function PickUpCard() {
  const auth = useContext(AuthContext)
  const navigate = useNavigate()
  const deviceId = useMemo(() => placeDeviceId(), [])
  const key = auth?.user?.id && deviceId ? `${PLACES_URL}?device_id=${encodeURIComponent(deviceId)}` : null
  // Read on open and on focus (the member comes back to the app after working on the desktop), never polled.
  const { data } = useSWR(key, jsonFetcher, { revalidateOnFocus: true, shouldRetryOnError: false })
  const [dismissed, setDismissed] = useState(readDismissed)
  // Switched off, the server answers no places (member_places.recent): it is the one authority on that.
  const places = placesToOffer(data?.places, dismissed)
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
                    <span className={styles.rowTitle}>{p.title}</span>
                    <span className={styles.rowSub}>On {p.device_label}</span>
                  </span>
                  <span className={styles.rowMeta}>{ago(p.at)}</span>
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
