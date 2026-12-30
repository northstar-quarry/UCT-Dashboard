import { useId, useState } from 'react'
import Sheet from '../../../../components/mobile/Sheet'
import UIcon from '../../../../components/ui/UIcon'
import { CancelButton, ChoiceField, FormRow, FormWindow, MainButton, TextField } from '../formParts'
import NoteSearchPicker from './NoteSearchPicker'
import {
  LEVEL_ROLES, TF_OPTIONS, cleanSymbol, itemLabel, roleOf, strictDay, tfLabel, todayET,
} from '../../lib/tradeCanvas'
import styles from './TradeCanvasBoard.module.css'

/**
 * Wave 11 lane 11D — the trade-plan canvas's windows. Every action a mouse
 * reaches by dragging or right-clicking has a real control here (a phone has
 * neither): add or edit a chart, add entry/stop/target or another level, draw
 * an arrow, link the canvas from a thesis, and the list of keys.
 *
 * Each is one of the Journal's own windows (formParts.jsx), named by its
 * visible title, and hands focus back to whatever opened it when it closes.
 */

const parsePrice = (raw) => {
  const n = Number(String(raw ?? '').replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}
const NO_PROBLEM = { at: '', text: '' }

// ── a chart card ──────────────────────────────────────────────────────────────

const SHOWS = [{ value: 'live', label: 'Live' }, { value: 'frozen', label: 'One day, frozen' }]

export function ChartDialog({ initial, defaultSymbol, onSubmit, onClose }) {
  const editing = Boolean(initial)
  const [symbol, setSymbol] = useState(initial?.symbol || defaultSymbol || '')
  const [tf, setTf] = useState(initial?.tf || 'D')
  const [mode, setMode] = useState(initial?.mode === 'frozen' ? 'frozen' : 'live')
  const [asOf, setAsOf] = useState(initial?.asOf || todayET())
  const [problem, setProblem] = useState(NO_PROBLEM)
  const formId = useId()
  const today = todayET()
  // a card made elsewhere can hold a timeframe this list does not offer
  const timeframes = TF_OPTIONS.some(([v]) => v === tf) ? TF_OPTIONS : [[tf, tfLabel(tf)], ...TF_OPTIONS]
  const submit = (e) => {
    e.preventDefault()
    const sym = cleanSymbol(symbol)
    if (!sym) { setProblem({ at: 'symbol', text: 'Type a ticker symbol, like NVDA.' }); return }
    if (mode === 'frozen') {
      const day = strictDay(asOf)
      if (!day) { setProblem({ at: 'day', text: 'Pick the day the chart is frozen at.' }); return }
      if (day > today) { setProblem({ at: 'day', text: 'A frozen chart cannot be dated after today.' }); return }
    }
    onSubmit({ symbol: sym, tf, mode, asOf: mode === 'frozen' ? asOf : null })
  }
  return (
    <FormWindow
      title={editing ? 'Edit chart' : 'Add a chart'} width={420} onClose={onClose} problem={problem.text} onEdit={() => setProblem(NO_PROBLEM)}
      foot={<><CancelButton onClick={onClose} /><MainButton type="submit" form={formId}>{editing ? 'Save chart' : 'Add chart'}</MainButton></>}
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        <FormRow>
          <TextField
            label="Ticker" value={symbol} onChange={(v) => setSymbol(v.toUpperCase())} wrong={problem.at === 'symbol'}
            placeholder="NVDA" autoFocus autoComplete="off" spellCheck={false}
          />
          <ChoiceField label="Timeframe" value={tf} onChange={setTf} options={timeframes.map(([value, label]) => ({ value, label }))} />
        </FormRow>
        <FormRow>
          <ChoiceField label="Shows" value={mode} onChange={(v) => { setMode(v); setProblem(NO_PROBLEM) }} options={SHOWS} />
          {mode === 'frozen' && <TextField label="Day" type="date" value={asOf} max={today} onChange={setAsOf} wrong={problem.at === 'day'} />}
        </FormRow>
        <p className={styles.formNote}>
          {mode === 'frozen' ? 'Stays as it was on that day, so the plan keeps what you saw.' : 'Follows the market.'}
        </p>
      </form>
    </FormWindow>
  )
}

// ── price levels ──────────────────────────────────────────────────────────────

const LIST_ONLY = { value: '', label: 'No chart, the list only' }
const KINDS = LEVEL_ROLES.map((r) => ({ value: r.id, label: r.id === 'custom' ? 'Other' : r.label }))

/** Add: entry, stop and target at once (any left blank are skipped) plus one
 *  more level. Edit: one level. */
export function LevelDialog({ initial, charts, defaultChartId, onSubmit, onClose }) {
  const editing = Boolean(initial)
  const formId = useId()
  const [chartId, setChartId] = useState(initial ? initial.chartId : (defaultChartId || null))
  const [prices, setPrices] = useState({ entry: '', stop: '', target: '' })
  const [customLabel, setCustomLabel] = useState('')
  const [customPrice, setCustomPrice] = useState('')
  const [role, setRole] = useState(initial?.role || 'custom')
  const [label, setLabel] = useState(initial?.label || '')
  const [price, setPrice] = useState(initial ? String(initial.price) : '')
  const [problem, setProblem] = useState(NO_PROBLEM)
  // A label that only repeats the kind goes along with it.
  const changeRole = (next) => {
    if (label.trim() === roleOf(role).label) setLabel(roleOf(next).label)
    setRole(next)
  }
  const submit = (e) => {
    e.preventDefault()
    if (editing) {
      const p = parsePrice(price)
      if (!p) { setProblem({ at: 'price', text: 'Type a price above zero.' }); return }
      onSubmit([{ role, label, price: p, chartId }])
      return
    }
    const out = []
    for (const r of ['entry', 'stop', 'target']) {
      if (!String(prices[r]).trim()) continue
      const p = parsePrice(prices[r])
      if (!p) { setProblem({ at: r, text: `The ${r} price is not a number above zero.` }); return }
      out.push({ role: r, label: roleOf(r).label, price: p, chartId })
    }
    if (String(customPrice).trim()) {
      const p = parsePrice(customPrice)
      if (!p) { setProblem({ at: 'custom', text: 'The other level’s price is not a number above zero.' }); return }
      out.push({ role: 'custom', label: customLabel.trim() || 'Level', price: p, chartId })
    }
    if (!out.length) { setProblem({ at: 'entry', text: 'Type at least one price.' }); return }
    onSubmit(out)
  }
  const drawOn = charts.length > 0 && (
    <ChoiceField
      label="Draw on" value={chartId || ''} onChange={(v) => setChartId(v || null)}
      options={[LIST_ONLY, ...charts.map((c) => ({ value: c.id, label: `${c.symbol} · ${tfLabel(c.tf)}` }))]}
    />
  )
  return (
    <FormWindow
      title={editing ? 'Edit level' : 'Add price levels'} width={440} onClose={onClose} problem={problem.text} onEdit={() => setProblem(NO_PROBLEM)}
      foot={<><CancelButton onClick={onClose} /><MainButton type="submit" form={formId}>{editing ? 'Save level' : 'Add levels'}</MainButton></>}
    >
      <form id={formId} className={styles.form} onSubmit={submit} noValidate>
        {editing ? (
          <>
            <FormRow>
              <ChoiceField label="Kind" value={role} onChange={changeRole} options={KINDS} />
              <TextField label="Price" value={price} inputMode="decimal" autoFocus onChange={setPrice} wrong={problem.at === 'price'} />
            </FormRow>
            <FormRow>
              <TextField label="Label" value={label} maxLength={60} onChange={setLabel} />
              {drawOn}
            </FormRow>
          </>
        ) : (
          <>
            <div className={styles.three}>
              {['entry', 'stop', 'target'].map((r, i) => (
                <TextField
                  key={r} label={`${roleOf(r).label} price`} value={prices[r]} inputMode="decimal" autoFocus={i === 0} autoComplete="off"
                  onChange={(v) => setPrices((p) => ({ ...p, [r]: v }))} wrong={problem.at === r}
                />
              ))}
            </div>
            <FormRow>
              <TextField label="Another level" value={customLabel} maxLength={60} placeholder="Add-on" autoComplete="off" onChange={setCustomLabel} />
              <TextField label="Its price" value={customPrice} inputMode="decimal" autoComplete="off" onChange={setCustomPrice} wrong={problem.at === 'custom'} />
            </FormRow>
            {drawOn || <p className={styles.formNote}>They go in the list of levels. Add a chart to see them as lines.</p>}
          </>
        )}
      </form>
    </FormWindow>
  )
}

// ── arrows ────────────────────────────────────────────────────────────────────

export function ArrowDialog({ from, items, edges, onAdd, onRemove, onClose }) {
  const formId = useId()
  const others = items.filter((i) => i.id !== from?.id)
  const [to, setTo] = useState(others[0]?.id || '')
  const [label, setLabel] = useState('')
  const byId = new Map(items.map((i) => [i.id, i]))
  const mine = edges.filter((e) => e.from === from?.id || e.to === from?.id)
  return (
    <FormWindow
      title="Arrows" width={420} onClose={onClose}
      foot={others.length
        ? <><CancelButton onClick={onClose} /><MainButton type="submit" form={formId}>Add arrow</MainButton></>
        : <CancelButton onClick={onClose}>Close</CancelButton>}
    >
      <form id={formId} className={styles.form} onSubmit={(e) => { e.preventDefault(); if (to) onAdd(to, label) }} noValidate>
        {others.length ? (
          <>
            <p className={styles.formNote}>From <strong>{itemLabel(from)}</strong></p>
            <FormRow long>
              <ChoiceField label="To" value={to} onChange={setTo} options={others.map((i) => ({ value: i.id, label: itemLabel(i) }))} />
              <TextField label="Label" value={label} maxLength={60} placeholder="if it holds" autoComplete="off" onChange={setLabel} />
            </FormRow>
          </>
        ) : <p className={styles.formNote}>Add another card first. An arrow joins two of them.</p>}
        {mine.length > 0 && (
          <ul className={styles.arrowList} aria-label="Arrows on this card">
            {mine.map((e) => {
              const words = e.from === from?.id ? `To ${itemLabel(byId.get(e.to))}` : `From ${itemLabel(byId.get(e.from))}`
              return (
                <li key={e.id}>
                  <span>{words}{e.label && <small>{e.label}</small>}</span>
                  <button type="button" className={styles.icon} aria-label={`Remove the arrow ${words[0].toLowerCase()}${words.slice(1)}`} title="Remove this arrow" onClick={() => onRemove(e.id)}>
                    <UIcon name="x" size={16} gold={false} />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </form>
    </FormWindow>
  )
}

// ── link from a thesis ────────────────────────────────────────────────────────

export function LinkThesisDialog({ canvasId, onPick, onClose }) {
  return (
    <Sheet open onClose={onClose} title="Link this plan from a note" labelledByTitle variant="auto" maxWidth={440}>
      <div className={styles.form}>
        <p className={styles.formNote}>
          Pick your thesis, or any note. It opens, and asks before the link is added at its end.
        </p>
        <NoteSearchPicker
          wide
          onPick={onPick}
          onCancel={onClose}
          exclude={canvasId ? [canvasId] : []}
          inputLabel="Find the note to link from"
          listLabel="Notes"
          placeholder="Find your thesis…"
        />
      </div>
    </Sheet>
  )
}

// ── keys ──────────────────────────────────────────────────────────────────────

export const KEYS = Object.freeze([
  ['T', 'Add a text card'],
  ['S', 'Add a sticky note'],
  ['C', 'Add a chart'],
  ['L', 'Add price levels'],
  ['A', 'Draw an arrow from the selected card'],
  ['Tab', 'Go to the next card, with Shift to the one before'],
  ['Arrow keys', 'Move the selected card, with Shift further. With none selected, move around'],
  ['Alt + arrow keys', 'Resize the selected card'],
  ['Enter', 'Edit the card'],
  ['Space', 'Add the card to the selection, or take it out'],
  ['Ctrl+A', 'Select every card'],
  ['Escape', 'Select none'],
  ['Ctrl+D', 'Duplicate the selection'],
  ['Delete', 'Delete the selection'],
  ['Ctrl+Z', 'Undo, with Shift redo'],
  ['+ and −', 'Zoom in and out'],
  ['0', 'Show everything'],
])

export function KeysDialog({ onClose }) {
  return (
    <Sheet open onClose={onClose} title="Canvas keys" labelledByTitle variant="auto" maxWidth={460}>
      <dl className={styles.keys}>
        {KEYS.map(([k, v]) => (
          <div key={k} className={styles.keyRow}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>
        ))}
      </dl>
    </Sheet>
  )
}
