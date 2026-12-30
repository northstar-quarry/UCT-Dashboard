// Audit 2026-11-05, S17 (M7), moved out of SetupsBoard.jsx for S15: the empty setups board's ask for the first plan,
// shared by the board and the Today home's "Setups near entry" card. Small on purpose: the board's charts stay in the
// board's chunk, and the plan maker loads on the press.
import { useId, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { notePath } from '../../../../hooks/useNoteBacklinks'
import styles from './EmptyNamesAsk.module.css'

/** One line and one field. "Plan it" opens a plan note for the ticker with its chart on it; where that is not switched
 *  on, the ticker's research page. Nothing is written before the press. */
export const FIRST_PLAN = Object.freeze({
  line: 'Type a ticker, draw its entry and stop on the chart, and the plan shows here.',
  notATicker: 'That is not a ticker. Try one like NVDA.',
  failed: "Couldn't start that plan. Nothing was saved, so try again.",
})

export default function FirstPlanAsk() {
  const navigate = useNavigate()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const inputId = `${useId()}-first-plan-ticker`
  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    const sym = value.trim().toUpperCase().replace(/^\$/, '')
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(sym)) { setProblem(FIRST_PLAN.notATicker); return }
    setBusy(true)
    setProblem('')
    try {
      const { createTradeCanvasNote, tradeCanvasEnabled } = await import('../../lib/tradeCanvasCreate')
      if (!tradeCanvasEnabled()) navigate(`/journal/notebook/research/${encodeURIComponent(sym)}`)
      else navigate(notePath((await createTradeCanvasNote({ ticker: sym })).id))
    } catch (err) {
      console.error('[setups] create trade plan failed', err)
      setProblem(FIRST_PLAN.failed)
      setBusy(false)
    }
  }
  return (
    <div className={styles.ask} data-first-plan="">
      <p className={styles.line}>{FIRST_PLAN.line}</p>
      <form className={styles.form} onSubmit={submit} noValidate>
        <label className="sr-only" htmlFor={inputId}>Ticker to plan</label>
        <input id={inputId} className={styles.input} value={value} placeholder="Ticker"
          autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(e) => { setValue(e.target.value); setProblem('') }} />
        <button type="submit" className={styles.chip} disabled={!value.trim() || busy}>{busy ? 'Opening…' : 'Plan it'}</button>
      </form>
      {problem && <p className={styles.problem} role="alert">{problem}</p>}
    </div>
  )
}
