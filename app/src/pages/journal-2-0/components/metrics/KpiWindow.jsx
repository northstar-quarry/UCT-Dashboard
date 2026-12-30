/**
 * The window for a figure of the member's own: its name, its formula, its dates, and the names a formula may use, which go
 * into the formula where the cursor stands when they are pressed.
 */
import { useRef, useState } from 'react'
import LoadFailed from '../LoadFailed'
import { CancelButton, ChoiceField, FormWindow, MainButton, TextField } from '../formParts'
import f from '../formParts.module.css'
import { PERIODS, VARIABLES } from './metricWords'
import s from './MetricsDashboard.module.css'

const EXAMPLE = 'net_pnl / days_traded'

/** `kpi`: the figure being changed, or null for a new one. `taken`: the names in use. `names`: what a formula may use. */
export default function KpiWindow({ kpi = null, taken, names, namesError, onNames, onSave, onClose }) {
  const [name, setName] = useState(kpi?.name || '')
  const [expr, setExpr] = useState(kpi?.expr || '')
  const [period, setPeriod] = useState(kpi?.period || '')
  const formula = useRef(null)
  const n = name.trim()
  const e = expr.trim()
  const double = n !== kpi?.name && taken.includes(n)
  // The server reads "name:formula" and "name@period".
  const odd = /[:@]/.test(n)
  const ready = n && e && !double && !odd

  const put = (word) => {
    const el = formula.current
    const at = el?.selectionStart ?? expr.length
    const end = el?.selectionEnd ?? at
    const next = `${expr.slice(0, at)}${word}${expr.slice(end)}`
    setExpr(next)
    // The cursor goes behind the word, once the field holds it.
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + word.length, at + word.length) })
  }
  const save = (ev) => { ev?.preventDefault(); if (ready) onSave({ name: n, expr: e, period }) }

  return (
    <FormWindow
      title={kpi ? 'Change this KPI' : 'Add a KPI'} onClose={onClose} width={520}
      problem={double ? 'You have a KPI with this name.' : odd ? 'A name cannot hold “:” or “@”.' : ''}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={!ready} onClick={save}>{kpi ? 'Save' : 'Add'}</MainButton></>}
    >
      <form className={f.body} onSubmit={save}>
        <TextField label="Name" value={name} maxLength={40} placeholder="P&L per day" wrong={double || odd} autoFocus={!kpi} onChange={setName} />
        <TextField label="Formula" ref={formula} value={expr} maxLength={200} placeholder={EXAMPLE} spellCheck="false" autoCapitalize="none" autoComplete="off" autoFocus={!!kpi} onChange={setExpr} />
        <ChoiceField label="Dates" value={period} options={PERIODS} onChange={setPeriod} />
        {/* The form's own Enter key; the button that is seen stands in the window's foot. */}
        <button type="submit" hidden disabled={!ready} />
      </form>
      <section className={s.names} aria-label="What a formula can use">
        <h3>What a formula can use</h3>
        {namesError && !names.length
          ? <LoadFailed what="the names a formula can use" error={namesError} onRetry={onNames} compact />
          : (
            <ul>
              {names.map((word) => (
                <li key={word}><button type="button" onClick={() => put(word)}><code>{word}</code>{VARIABLES[word] && <span>{VARIABLES[word]}</span>}</button></li>
              ))}
            </ul>
          )}
        <p>Numbers, + − * / and brackets work too, and abs(), min(), max() and round().</p>
      </section>
    </FormWindow>
  )
}
