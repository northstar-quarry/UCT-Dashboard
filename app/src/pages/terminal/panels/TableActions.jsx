// What a table can DO besides show: tell you overnight when a stock joins or leaves it, become a watchlist, and take a
// plain-English description. All three are the Screener's own doors; one that is switched off shows nothing here.
import { useEffect, useState } from 'react'
import CriteriaBox from '../../screener/shell/CriteriaBox'
import { grammarAvailable } from '../../screener/shell/criteriaApi'
import { promoteAvailable, promoteScreen } from '../../screener/shell/promoteApi'
import { alertFor, alertSpecOf, canAlert, scanBodyOf, withLogic } from './buildTableModel'
import useTableAlerts from './useTableAlerts'
import styles from './marketPanels.module.css'

const count = (n) => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? 'stock' : 'stocks'}`

export function AlertButton({ id, name, table, changed }) {
  const on = !!id && canAlert(table)
  const { available, alerts, error, retry, turnOn, resume, turnOff } = useTableAlerts(on)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null)
  if (!on) return null
  if (error) return <span className={styles.lede} role="status">Alerts could not be read. <button type="button" className={styles.linkBtn} onClick={retry}>Retry</button></span>
  if (!available) return null
  const found = alertFor(alerts, id, table)
  const live = !!found && !found.alert.suspended
  const act = async (fn, done) => {
    setBusy(true); setNote(null)
    try { await fn(); setNote(done) } catch (e) { setNote(e?.said || 'The alert could not be changed just now. Try again.') } finally { setBusy(false) }
  }
  const start = () => act(
    () => (found && !live && !found.stale ? resume(found.alert.id) : turnOn({ id, name, spec: alertSpecOf(table), was: found?.alert })),
    'On. You get one message on a weekday morning when a stock has joined or left. The first can come after two nightly updates, and a table of more than 500 stocks is not watched.')
  return (
    <>
      <button type="button" className={styles.chip} aria-pressed={live} disabled={busy || changed} data-testid="terminal-table-alert"
        title={changed ? 'Save your changes first: the alert watches the saved table.' : 'One message overnight when a stock joins or leaves this table.'}
        onClick={() => (live ? act(() => turnOff(found.alert.id), 'Alert off.') : start())}>{live ? 'Alert on' : 'Alert me'}</button>
      {live && found.stale && !changed ? (
        <span className={styles.note} style={{ order: 1 }} role="status">Your alert still watches this table as it was before you changed it.{' '}
          <button type="button" className={styles.linkBtn} disabled={busy} data-testid="terminal-table-alert-update" onClick={start}>Update the alert</button></span>
      ) : null}
      {note ? <p className={styles.note} style={{ order: 1 }} role="status" data-testid="terminal-table-alert-note">{note}</p> : null}
    </>
  )
}

export function WatchlistButton({ name, table }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null)
  useEffect(() => { let live = true; promoteAvailable().then((a) => { if (live) setOpen(!!a) }); return () => { live = false } }, [])
  if (!open) return null
  const make = async () => {
    setBusy(true); setNote(null)
    try {
      const { page: _p, page_size: _s, ...spec } = scanBodyOf(table)
      const out = await promoteScreen({ spec, name })
      setNote(out.truncated ? `New watchlist "${name}": the first ${count(out.taken)} of ${count(out.matched)}.` : `New watchlist "${name}" with ${count(out.added)}.`)
    } catch (e) { setNote(e?.message || 'The watchlist could not be made just now. Try again.') } finally { setBusy(false) }
  }
  return (
    <>
      <button type="button" className={styles.chip} disabled={busy} data-testid="terminal-table-watchlist" title="Make a watchlist of the stocks in this table now" onClick={make}>{busy ? 'Saving…' : 'To watchlist'}</button>
      {note ? <p className={styles.note} style={{ order: 1 }} role="status">{note}</p> : null}
    </>
  )
}

/** "Describe it": plain English (or typed rules) into the table's grouped rules. */
export function DescribeButton({ table, onChange }) {
  const [door, setDoor] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => { let live = true; grammarAvailable().then((ok) => { if (live) setDoor(ok) }); return () => { live = false } }, [])
  if (!door) return null
  return (
    <>
      <button type="button" className={styles.chip} aria-expanded={open} data-testid="terminal-table-describe" title="Say what you want in plain English" onClick={() => setOpen((o) => !o)}>Describe it</button>
      {open ? <div style={{ flex: '1 1 100%', minWidth: 0 }} data-testid="terminal-table-describe-box"><CriteriaBox logic={table.rest.logic} onApply={(logic) => onChange(withLogic(table, logic))} /></div> : null}
    </>
  )
}
