/* "Tap a price, alert here" (ROUND-3 #7, lane CH): the offer a hold on the phone chart's price axis raises
 * (priceAxisAlertHold.js), and the alert sheet it opens, prefilled with the held level. The hold never creates an
 * alert: the offer opens the sheet, and the member still presses "Alert above" / "Alert below" there.
 *
 * Loaded lazily by StockChart, and only once a hold has happened: nothing here is on any page's first open.
 */
import { useEffect, useRef, useState } from 'react'
import haptics from '../mobile/haptics'
import MobileAlertSheet from '../../pages/charts/mobile/MobileAlertSheet'
import { quotePrice, quoteNumber } from '../../lib/presentation/quoteFormat'
import s from './PriceAxisAlertOffer.module.css'

export const OFFER_TIMEOUT_MS = 5000

export default function PriceAxisAlertOffer({ offer, sym, onDone }) {
  const [sheet, setSheet] = useState(false)
  const box = useRef(null)
  // The offer stays a few seconds, or until a touch anywhere else: it is a question, not furniture.
  useEffect(() => {
    if (sheet) return undefined
    const t = setTimeout(() => onDone?.(), OFFER_TIMEOUT_MS)
    const away = (e) => { if (!box.current?.contains(e.target)) onDone?.() }
    // Armed after the hold's own finger lifts, so the lift that raised the offer does not dismiss it.
    const arm = setTimeout(() => window.addEventListener('pointerdown', away, true), 0)
    return () => { clearTimeout(t); clearTimeout(arm); window.removeEventListener('pointerdown', away, true) }
  }, [sheet, onDone, offer])
  const level = quotePrice(quoteNumber(offer.price))
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const top = Math.max(32, Math.min(vh - 32, offer.clientY - 44))
  const right = Math.max(8, (typeof window === 'undefined' ? 0 : window.innerWidth) - offer.axisLeft + 6)
  return (
    <>
      {!sheet && (
        <div ref={box} className={s.offer} style={{ top, right }} role="group" aria-label={`Alert at ${level}`}
          data-testid="axis-alert-offer">
          <button type="button" className={s.set} onClick={() => { haptics.tap(); setSheet(true) }}>
            Set alert at <span className={s.level}>{level}</span>
          </button>
          <button type="button" className={s.dismiss} aria-label="Dismiss" onClick={() => onDone?.()}>✕</button>
        </div>
      )}
      <MobileAlertSheet open={sheet} onClose={() => { setSheet(false); onDone?.() }} sym={sym} price={offer.price} />
    </>
  )
}
