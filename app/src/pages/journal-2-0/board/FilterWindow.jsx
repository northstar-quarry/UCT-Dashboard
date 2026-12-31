// The board's one filter: side, symbol, and what the member tagged their trades with. Every widget on the board that
// reads trades follows it (filters.js).
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import LoadFailed from '../components/LoadFailed'
import { DEFS_URL, getJson } from '../lib/builtWidgets'
import { CLEARED, LISTS, SIDES, cleanSymbol, filterCount, toggled } from './filters'
import { Choice, Panel, Tick } from './panelKit'
import s from './Board.module.css'

// A read that failed is an error, never an empty list: until 2026-12-31 a member with fifty tagged trades was told on a weak connection
// that they had not used a setup yet. No answer at all is the connection's fault, and a TypeError is how LoadFailed knows.
async function vocabulary(url) {
  const got = await getJson(url)
  if (!got.ok) throw got.status ? new Error(got.code) : new TypeError(got.code)
  return Array.isArray(got.data.values) ? got.data.values.filter(v => typeof v === 'string') : []
}
const useWords = list => useSWR(`${DEFS_URL}/vocabulary?field=${list.field}`, vocabulary, { revalidateOnFocus: false })
const YOURS = { setups: 'your setups', mistakes: 'your mistake tags', emotions: 'your feeling tags' }
const [SETUPS, MISTAKES, FEELINGS] = LISTS
const NONE = Object.freeze([])
export const FILTER_HINT = 'Every widget on this board that reads trades follows these.'

function List({ list, read: { data, isLoading, error }, chosen, onToggle }) {
  // A value chosen earlier and since gone from the member's own list can still be unticked.
  const values = useMemo(() => [...new Set([...(data || []), ...chosen])], [data, chosen])
  if (error && !values.length) return null            // said once, for every list that could not be read
  return (
    <>
      <p className={s.group}>{list.label}</p>
      {isLoading && <p className={s.wNote} role="status">Loading</p>}
      {!isLoading && !values.length && <p className={s.wNote}>{`You have not used a ${list.label.toLowerCase()} on a trade yet.`}</p>}
      {values.length > 0 && <div className={s.card} role="group" aria-label={list.label}>{values.map(v => <Tick key={v} name={list.words(v)} checked={chosen.includes(v)} onChange={() => onToggle(v)} />)}</div>}
    </>
  )
}

export default function FilterWindow({ settings, api, onClose, opener }) {
  const stored = settings.symbol || ''
  const [symbol, setSymbol] = useState(stored)
  // It can also be cleared from the bar or from a widget: the box says what is set.
  const [seen, setSeen] = useState(stored)
  if (stored !== seen) { setSeen(stored); setSymbol(stored) }
  const commit = () => { const v = cleanSymbol(symbol); setSymbol(v); api.setSetting('symbol', v || undefined) }
  const count = filterCount(settings)
  const reads = [[SETUPS, useWords(SETUPS)], [MISTAKES, useWords(MISTAKES)], [FEELINGS, useWords(FEELINGS)]]
  return (
    <Panel title="Filter this board" onClose={onClose} opener={opener} testId="board-filters"
      foot={<><button type="button" className={s.quiet} disabled={!count} onClick={() => Object.entries(CLEARED).forEach(([k, v]) => api.setSetting(k, v))}>Clear filters</button>
        <button type="button" className={s.quiet} onClick={() => { commit(); onClose() }}>Done</button></>}>
      <p className={s.wNote}>{FILTER_HINT}</p>
      <div className={s.card}>
        <div className={s.field}>
          <span className={s.fieldText}>Symbol</span>
          <input className={s.input} style={{ width: 132 }} value={symbol} placeholder="Any symbol" aria-label="Symbol" maxLength={12} autoCapitalize="characters" autoComplete="off"
            onChange={e => setSymbol(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
        </div>
        <Choice name="Side" value={settings.side === 'Long' || settings.side === 'Short' ? settings.side : 'all'} options={SIDES}
          onChange={v => api.setSetting('side', v === 'all' ? undefined : v)} />
      </div>
      <LoadFailed failures={reads.map(([l, read]) => ({ what: YOURS[l.key], error: read.error, retry: () => read.mutate(), stale: Boolean(read.data) }))} />
      {reads.map(([l, read]) => <List key={l.key} list={l} read={read} chosen={Array.isArray(settings[l.key]) ? settings[l.key] : NONE}
        onToggle={v => api.setSetting(l.key, toggled(settings[l.key], v))} />)}
    </Panel>
  )
}
