// The scan board's "Why it's here" widget: the selected stock as a card. It carries what
// ChartPane's header, tags and "Why it's here" strip carry today, laid top to bottom, with News as
// a second tab (the chart widget's own News & Catalysts widget is portalled into `setNewsEl`).
import { useState } from 'react'
import { NO_STRUCTURE_TEXT, setupLine } from '../setupLine'
import { earningsText } from '../dates'
import { paneFacts } from '../paneFacts'
import UIcon from '../../../../components/ui/UIcon'
import Facts, { Parts } from '../Facts'
import focus from '../FocusScreener.module.css'
import s from './Board.module.css'

const BUSY_TITLE = 'Waiting for the new screen to load'

const Met = () => <span className={s.dWhyMark} aria-hidden="true"><UIcon name="check" size={12} gold={false} /></span>
const MAX_RULES = 4
const dayOf = iso => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const daysOf = p => (p.days?.length ? `: ${p.days.map(dayOf).join(', ')}${p.n > p.days.length ? ` and ${p.n - p.days.length} earlier` : ''}` : '')

// `own`: the list's rules in the member's own words, [{ id, name, parts: what each was read as, with the days it was true on, or null }].
// `called`: what the list this card reads calls the stock ("Extended", "One-day move"), where that list names stocks in words of
// its own. The card then says the same first, and what the chart's own shape is called comes after it, among the facts.
// `lists`: the ready-made lists the stock is on, { label, items: [{ id, name, description }], open }. Pressing one opens it.

export default function DetailsCard({ row, why, now, onOpenFilters, onFlag, isFlagged, onWatch, structures, theme = null, busy = false, news = false, setNewsEl, framed = true, called = null, own = null, lists = null }) {
  const [tab, setTab] = useState('why')
  const showNews = news && tab === 'news'
  // `framed: false` (the Screener workspace): the widget's own frame draws the edge and the name.
  const box = framed ? `${s.widget} ${s.details}` : `${s.plain} ${s.details}`
  const head = framed && (
    <div className={s.dTabs} role="tablist" aria-label="Stock details">
      <button type="button" role="tab" aria-selected={!showNews} className={!showNews ? s.dTabOn : s.dTab} onClick={() => setTab('why')}>Why it&apos;s here</button>
      {news && <button type="button" role="tab" aria-selected={showNews} className={showNews ? s.dTabOn : s.dTab} onClick={() => setTab('news')}>News</button>}
    </div>
  )
  // The news host stays mounted (hidden) so the portalled widget keeps its state between tabs.
  const newsHost = news ? <div ref={setNewsEl} className={showNews ? s.dNews : s.hidden} /> : null
  if (!row) return <section className={box}>{head}<p className={s.dEmpty}>Pick a stock from the list</p>{newsHost}</section>
  const st = setupLine(row, structures)
  const names = (called || []).filter(Boolean), theirs = names.length > 0
  const factText = paneFacts(row)
  const shape = theirs && st.text !== NO_STRUCTURE_TEXT ? st : null
  const items = (why?.items || []).filter(it => (it.kind !== 'note' || !names.includes(it.label)) && !(own && it.own))
  const hidden = why?.filters == null ? (why?.items?.length || 0) - MAX_RULES + (why?.more || 0) : Math.max(0, why.tested - (own ? why.items.filter(it => it.own).length : 0) - MAX_RULES) + why.more
  const waiting = why?.naming || 0 // their names are on their way: the same lines, empty (whyItsHere.namingOf)
  const earn = earningsText(row.next_earnings_date, now)
  const industry = row.industry || row.sector
  const actions = (
    <div className={s.dActions}>
      <button type="button" className={`${isFlagged ? focus.btnOn : focus.btn} ${busy ? focus.btnBusy : ''}`} aria-pressed={!!isFlagged}
        aria-disabled={busy ? 'true' : undefined} title={busy ? BUSY_TITLE : undefined} onClick={() => onFlag(row)}>Flag</button>
      <button type="button" className={`${focus.btnPrimary} ${busy ? focus.btnBusy : ''}`}
        aria-disabled={busy ? 'true' : undefined} title={busy ? BUSY_TITLE : undefined} onClick={() => onWatch(row)}>Add to watchlist</button>
    </div>
  )
  return (
    <section className={box} aria-label={`${row.ticker} details`} data-testid="board-details">
      {head}
      {newsHost}
      {!showNews && (
        <div className={framed ? s.dBody : `${s.dBody} ${s.dClose}`}>
          <div className={framed ? s.dHead : `${s.dHead} ${s.dBeside}`}>
            <span className={s.dTicker}>{row.ticker}</span>
            <span className={s.dSub}><Facts text={[row.company, industry].filter(Boolean).join(' · ')} /></span>
            {!framed && actions}
          </div>
          <div className={s.dTags}>
            {theirs ? names.map(n => <span key={n} className={focus.setupTag}>{n}</span>) : <span className={focus.setupTag} title={st.title || undefined}>{st.text}</span>}
            {st.detail && <span className={focus.setupTag}>{st.detail}</span>}
            {theme && <span className={focus.setupTag}>{theme}</span>}
            {earn && <span className={earn.soon ? focus.paneEarnSoon : focus.paneFacts}>{earn.text}</span>}
          </div>
          {(shape || factText) && <p className={s.dFacts}><Facts wrap tip={shape?.title} text={[shape?.text, factText].filter(Boolean).join(' · ')} /></p>}
          {lists?.items.length > 0 && (
            <div className={s.dLists} role="group" aria-label={lists.label}>
              <Parts parts={lists.items.map((it, i) => <>{i === 0 && <span className={s.dListsHead}>{lists.label} </span>}<button type="button" title={it.description || undefined} onClick={() => lists.open(it)}>{it.name}</button></>)} />
            </div>
          )}
          {(items.length > 0 || own || waiting > 0) && (
            <ul className={s.dWhy} aria-busy={waiting > 0 || undefined}>
              {(own || []).map(r => (
                <li key={r.id} className={s.dWhyItem}>
                  <Met />
                  <span className={s.dWhyText}>{r.name}{r.parts?.map((p, i) => ((p.text !== r.name || p.days?.length > 0) && <span key={i} className={s.dWhySub}>{p.text}{daysOf(p)}</span>))}</span>
                </li>
              ))}
              {waiting > 0 && <li className="sr-only">Loading the reasons</li>}
              {Array.from({ length: waiting }, (_, i) => (
                <li key={`wait-${i}`} className={s.dWhyItem} aria-hidden="true">
                  <span className={s.dWhyMark} data-note="" /><span><span className={s.dWhyWait} style={{ width: `${38 + (i * 17) % 30}%` }}>&nbsp;</span></span>
                </li>
              ))}
              {items.slice(0, MAX_RULES).map((it, i) => (
                <li key={i} className={s.dWhyItem}>
                  {it.kind === 'check' ? <Met /> : <span className={s.dWhyMark} data-note="" aria-hidden="true" />}
                  <span className={s.dWhyText}>{it.label}</span>
                  {it.value && <span className={s.dWhyValue}>{it.value}</span>}
                </li>
              ))}
              {hidden > 0 && <li className={s.dWhyMore}><button type="button" className={focus.linkBtn} onClick={onOpenFilters}>Show all {why.filters == null ? `${why.items.length + (why.more || 0)} rules` : why.filters === 1 ? '1 filter' : `${why.filters} filters`}</button></li>}
            </ul>
          )}
          {framed && actions}
        </div>
      )}
    </section>
  )
}
