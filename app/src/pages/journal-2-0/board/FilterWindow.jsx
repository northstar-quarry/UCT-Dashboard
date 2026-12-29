// The board's one filter: side, symbol, and what the member tagged their trades with. Every widget on the board that
// reads trades follows it (filters.js).
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { DEFS_URL, getJson } from '../lib/builtWidgets'
import { CLEARED, LISTS, SIDES, cleanSymbol, filterCount, toggled } from './filters'
import { Choice, Panel, Tick } from './panelKit'
import s from './Board.module.css'

async function vocabulary(url) {
  const got = await getJson(url)
  return got.ok && Array.isArray(got.data.values) ? got.data.values.filter(v => typeof v === 'string') : []
}
export const FILTER_HINT = 'Every widget on this board that reads trades follows these.'

function List({ list, chosen, onToggle }) {
  const { data, isLoading } = useSWR(`${DEFS_URL}/vocabulary?field=${list.field}`, vocabulary, { revalidateOnFocus: false })
  // A value chosen earlier and since gone from the member's own list can still be unticked.
  const values = useMemo(() => [...new Set([...(data || []), ...chosen])], [data, chosen])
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
      {LISTS.map(l => <List key={l.key} list={l} chosen={Array.isArray(settings[l.key]) ? settings[l.key] : []}
        onToggle={v => api.setSetting(l.key, toggled(settings[l.key], v))} />)}
    </Panel>
  )
}
