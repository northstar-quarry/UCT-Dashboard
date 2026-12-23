import { useState } from 'react'
import useSWR from 'swr'
import Sheet from '../../../components/mobile/Sheet'
import UIcon from '../../../components/ui/UIcon'
import haptics from '../../../components/mobile/haptics'
import useWatchlistAlerts, { createPriceAlert } from '../../../hooks/useWatchlistAlerts'
import { editPriceAlert } from '../../../hooks/priceAlertEdits'
import { alertRefusal } from '../../../lib/priceAlert'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import { useIsTablet } from '../../../hooks/useBreakpoint'
import styles from './MobileCharts.module.css'
import as from './MobileAlertSheet.module.css'
import { SHEET_ALERTS_KEY, EXPIRY_CHOICES, expiryFor } from './alertSheetModel'
import IndicatorAlertRows from './IndicatorAlertRows'
import { priceInput, quoteNumber, quotePrice } from '../../../lib/presentation/quoteFormat'
import { etDate } from '../../../lib/presentation/marketTime'

/* Price alert from the chart — the TradingView-mobile staple. A big decimal
 * input seeded from the live price, and two commit buttons that ARE the
 * direction ("Alert above" / "Alert below"), so there is no separate picker
 * step. Rides the same createAlert the desktop chart's right-click uses, so
 * delivery (bell + email + Discord + sound) is identical.
 *
 * ⭐ Top-tier audit #10 (2026-12-22): a "% move" kind ("NVDA up 5% on the day", measured from the session before's
 * close on the server), "Once" or "Every time", an expiry, and EDIT IN THE SHEET: each of the symbol's alerts opens
 * its own editor here (level or percent, side, once/every time, expiry), so a phone never needs the desktop card.
 *
 * State lives in AlertBody, which the Sheet unmounts on close — every open
 * re-seeds from the CURRENT live price with no reset effects.
 */
// `editId` (Lane CTX, the stock page's "Your context"): open straight on that alert's editor, the row a member tapped.
// `price` (ROUND-3 #7, lane CH, "tap a price, alert here"): the level a hold on the chart's price axis chose; the box
// opens on it instead of the live price. It only FILLS the box: the member still presses Alert above / below.
export default function MobileAlertSheet({ open, onClose, sym, className = '', editId = null, price = null }) {
  // App defect N7 (2026-12-20): on an iPad the sheet ran the full width of the screen for a one-field form. A tablet
  // gets a centred card (iPadOS's form-sheet size); a phone keeps the bottom sheet. Read when the sheet OPENS (a
  // tap), so the first-paint staleness of a media-query hook does not apply.
  const tablet = useIsTablet()
  return (
    <Sheet open={open} onClose={onClose} variant={tablet ? 'modal' : 'bottom-sheet'} maxWidth={tablet ? 480 : undefined}
      title={`Alert — ${sym}`} ariaLabel="Set price alert" className={className}>
      <AlertBody sym={sym} onClose={onClose} editId={editId} price={price} />
    </Sheet>
  )
}

const fetchList = (url) => fetch(url).then((r) => (r.ok ? r.json() : [])).catch(() => [])

// lib/presentation/quoteFormat: what the sheet SHOWS is the shared quote text ("1,234.56", "0.0045"); what seeds an
// editable box is `priceInput` (plain digits, the same precision), so the value a member edits still parses.
const fmtPx = (v) => quotePrice(quoteNumber(v))
const fmtPct = (v) => `${Number(v)}%`.replace(/\.0+%$/, '%')
// The end date in the market's calendar and US form ("Dec 22"), never the phone's region (a German phone read "22.12.").
const fmtDay = (iso) => etDate(iso)
const isMove = (a) => a?.alert_type === 'pct_move'
const followsLine = (a) => !!a?.drawing_id || a?.alert_type === 'trendline'

function AlertBody({ sym, onClose, editId = null, price = null }) {
  const { createAlert, deleteAlert, getAlertsForSym } = useWatchlistAlerts()
  // No poll of its own: the hook above already polls the plain list, and every write here revalidates every
  // `/api/watchlist-alerts*` key (revalidateAllAlerts), this one included.
  const { data } = useSWR(SHEET_ALERTS_KEY, fetchList, { dedupingInterval: 10000 })
  const { prices } = useRealtimePrices([sym])
  const S = String(sym || '').toUpperCase()
  // The symbol's armed alerts, so state is visible and nobody stacks blind duplicates. Until the sheet's own read
  // answers, the plain read the chart already holds shows the price alerts (no empty flash for a list that exists).
  const nowIso = new Date().toISOString()
  const active = (Array.isArray(data) ? data : getAlertsForSym(sym))
    .filter((a) => a.sym === S && a.is_active && !(a.expires_at && a.expires_at <= nowIso))
  const live = prices?.[sym]?.price
  const prevClose = Number(prices?.[sym]?.prev_close)
  const [kind, setKind] = useState('price')        // 'price' | 'pct_move'
  const [value, setValue] = useState(() => priceInput(Number.isFinite(price) && price > 0 ? price : live))
  const [pct, setPct] = useState('5')
  const [repeat, setRepeat] = useState(false)
  const [expiry, setExpiry] = useState('never')
  const [status, setStatus] = useState(null)   // null | 'done' | 'error' | 'refused'
  const [refusal, setRefusal] = useState('')    // the server's own sentence
  const [editing, setEditing] = useState(editId)  // the alert id whose editor is open

  const move = kind === 'pct_move'
  const num = Number.parseFloat(move ? pct : value)
  const valid = Number.isFinite(num) && num > 0 && (!move || num <= 100)

  const fire = async (direction) => {
    if (!valid) return
    if (move && direction === 'below' && num >= 100) return
    try {
      const exp = expiryFor(expiry)
      // A plain price alert (once, never expires) is the desktop right-click's own call, byte for byte; only the new
      // options build the fuller body.
      const plain = !move && !repeat && !exp
      const body = { sym, target_price: num, direction, repeat }
      if (move) body.alert_type = 'pct_move'
      if (exp) body.expires_at = exp
      const refused = alertRefusal(await (plain ? createAlert(sym, num, direction) : createPriceAlert(body)))
      if (refused) { setStatus('refused'); setRefusal(refused); return }
      haptics.success()
      setStatus('done')
      setTimeout(onClose, 900)
    } catch {
      setStatus('error')
    }
  }

  const movePreview = (dir) => (Number.isFinite(prevClose) && prevClose > 0 && valid
    ? fmtPx(prevClose * (dir === 'above' ? 1 + num / 100 : 1 - num / 100)) : null)

  return (
    <div className={styles.alertBody}>
      <div className={as.kinds} role="radiogroup" aria-label="Alert kind">
        {[['price', 'Price'], ['pct_move', '% move today']].map(([k, label]) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k}
            className={`${as.kind} ${kind === k ? as.kindOn : ''}`}
            onClick={() => { setKind(k); setStatus(null) }}>{label}</button>
        ))}
      </div>
      {Number.isFinite(live) && (
        <div className={styles.alertLive}>
          Last price <span className={styles.alertLivePx}>{fmtPx(live)}</span>
          {move && Number.isFinite(prevClose) && prevClose > 0 && (
            <> · prior close <span className={styles.alertLivePx}>{fmtPx(prevClose)}</span></>
          )}
        </div>
      )}
      {move ? (
        <div className={as.pctWrap}>
          <input
            className={styles.alertInput}
            value={pct}
            onChange={(e) => { setPct(e.target.value.replace(/[^0-9.]/g, '')); setStatus(null) }}
            inputMode="decimal"
            aria-label="Move in percent"
            autoComplete="off"
          />
          <span className={as.pctSign} aria-hidden="true">%</span>
        </div>
      ) : (
        <input
          className={styles.alertInput}
          value={value}
          onChange={(e) => { setValue(e.target.value.replace(/[^0-9.]/g, '')); setStatus(null) }}
          inputMode="decimal"
          aria-label="Alert price"
          placeholder={Number.isFinite(live) ? undefined : 'Price'}
          autoComplete="off"
        />
      )}
      <AlertOptions repeat={repeat} setRepeat={setRepeat} expiry={expiry} setExpiry={setExpiry} />
      <div className={styles.alertActions}>
        <button
          type="button"
          className={`${styles.alertBtn} ${styles.alertBtnUp}`}
          disabled={!valid || status === 'done'}
          onClick={() => fire('above')}
        >
          {move ? `Up ${valid ? fmtPct(num) : ''}` : 'Alert above'}
          {move && movePreview('above') && <span className={as.btnSub}>at {movePreview('above')}</span>}
        </button>
        <button
          type="button"
          className={`${styles.alertBtn} ${styles.alertBtnDown}`}
          disabled={!valid || status === 'done' || (move && num >= 100)}
          onClick={() => fire('below')}
        >
          {move ? `Down ${valid ? fmtPct(num) : ''}` : 'Alert below'}
          {move && movePreview('below') && <span className={as.btnSub}>at {movePreview('below')}</span>}
        </button>
      </div>
      {status === 'done' && <div className={styles.alertOk}>Alert set — you’ll get a ping when it hits.</div>}
      {status === 'refused' && <div className={styles.alertErr} role="alert">{refusal}</div>}
      {status === 'error' && <div className={styles.alertErr}>Couldn’t save the alert — try again.</div>}

      {active.length > 0 && (
        <div className={styles.alertList}>
          <div className={styles.sectionLabel}>Active alerts on {sym}</div>
          {active.map((a) => (editing === a.id
            ? <AlertEditor key={a.id} alert={a} onDone={() => setEditing(null)} />
            : (
              <div key={a.id} className={styles.alertRow} data-alert-row={a.id}>
                <span className={`${styles.alertDir} ${a.direction === 'above' ? styles.chgUp : styles.chgDown}`}>
                  {a.direction === 'above' ? '▲' : '▼'}
                </span>
                <span className={styles.alertRowPx}>
                  {isMove(a) ? `${a.direction === 'above' ? '+' : '−'}${fmtPct(a.target_price)}` : fmtPx(a.target_price)}
                </span>
                <span className={styles.alertRowKind}>
                  {isMove(a) ? 'on the day' : a.direction === 'above' ? 'crosses above' : 'crosses below'}
                  {(a.repeat || a.expires_at) && (
                    <span className={as.rowTags}>
                      {a.repeat ? ' · every time' : ''}{a.expires_at ? ` · until ${fmtDay(a.expires_at)}` : ''}
                    </span>
                  )}
                </span>
                {!followsLine(a) && (
                  <button
                    type="button"
                    className={styles.alertDel}
                    aria-label={`Edit ${a.direction} alert at ${isMove(a) ? fmtPct(a.target_price) : a.target_price}`}
                    data-testid="alert-edit"
                    onClick={() => { haptics.tap(); setEditing(a.id) }}
                  >
                    <UIcon name="edit" size={15} gold={false} />
                  </button>
                )}
                <button
                  type="button"
                  className={styles.alertDel}
                  aria-label={`Delete ${a.direction} alert at ${isMove(a) ? fmtPct(a.target_price) : a.target_price}`}
                  onClick={() => { haptics.tap(); deleteAlert(a.id) }}
                >
                  <UIcon name="trash" size={15} gold={false} />
                </button>
              </div>
            )))}
        </div>
      )}
      {/* Lane R1 #4: the symbol's indicator alerts (made on the desktop chart): listed, On / Off, Delete. LAST, so its
          arrival moves nothing above it. */}
      <IndicatorAlertRows sym={sym} />
    </div>
  )
}

function AlertOptions({ repeat, setRepeat, expiry, setExpiry, keepLabel }) {
  return (
    <div className={as.options}>
      <label className={as.option}>
        <span className={as.optionLabel}>Goes off</span>
        <select className={as.select} value={repeat ? 'every' : 'once'} aria-label="Goes off"
          onChange={(e) => setRepeat(e.target.value === 'every')}>
          <option value="once">Once</option>
          <option value="every">Every time</option>
        </select>
      </label>
      <label className={as.option}>
        <span className={as.optionLabel}>Expires</span>
        <select className={as.select} value={expiry} aria-label="Expires" onChange={(e) => setExpiry(e.target.value)}>
          {keepLabel && <option value="keep">{keepLabel}</option>}
          {EXPIRY_CHOICES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </label>
    </div>
  )
}

/** One alert's editor, in the sheet: its level (or percent), side, once/every time, expiry. Save = PATCH. */
function AlertEditor({ alert, onDone }) {
  const move = isMove(alert)
  const [value, setValue] = useState(() => (move ? String(Number(alert.target_price)) : priceInput(alert.target_price)))
  const [direction, setDirection] = useState(alert.direction)
  const [repeat, setRepeat] = useState(!!alert.repeat)
  const [expiry, setExpiry] = useState(alert.expires_at ? 'keep' : 'never')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const num = Number.parseFloat(value)
  const valid = Number.isFinite(num) && num > 0 && (!move || num < (direction === 'below' ? 100 : 100.0001))

  const save = async () => {
    if (!valid || saving) return
    setSaving(true)
    const changes = { target_price: num, direction, repeat }
    if (expiry !== 'keep') changes.expires_at = expiryFor(expiry)
    const res = await editPriceAlert(alert.id, changes)
    setSaving(false)
    if (!res.ok) { setError(res.error); haptics.warn(); return }
    haptics.success()
    onDone()
  }

  return (
    <div className={as.editor} data-testid="alert-editor">
      <div className={as.editorRow}>
        <div className={as.kinds} role="radiogroup" aria-label="Side">
          {[['above', move ? 'Up' : 'Above'], ['below', move ? 'Down' : 'Below']].map(([d, label]) => (
            <button key={d} type="button" role="radio" aria-checked={direction === d}
              className={`${as.kind} ${direction === d ? as.kindOn : ''}`} onClick={() => setDirection(d)}>{label}</button>
          ))}
        </div>
        <div className={as.pctWrap}>
          <input className={`${styles.alertInput} ${as.editInput}`} value={value} inputMode="decimal" autoComplete="off"
            aria-label={move ? 'Move in percent' : 'Alert price'}
            onChange={(e) => { setValue(e.target.value.replace(/[^0-9.]/g, '')); setError('') }} />
          {move && <span className={as.pctSign} aria-hidden="true">%</span>}
        </div>
      </div>
      <AlertOptions repeat={repeat} setRepeat={setRepeat} expiry={expiry} setExpiry={setExpiry}
        keepLabel={alert.expires_at ? `Until ${fmtDay(alert.expires_at)}` : null} />
      {error && <div className={styles.alertErr} role="alert">{error}</div>}
      <div className={styles.alertActions}>
        <button type="button" className={`${styles.alertBtn} ${as.cancel}`} onClick={onDone}>Cancel</button>
        <button type="button" className={`${styles.alertBtn} ${as.save}`} disabled={!valid || saving} onClick={save}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
