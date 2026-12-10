// DLST (2026-11-28): the delisted names the site keeps charts for. `DLST` is the list; `LEH DLST` one name.
//
//   GET /api/delisted/list    (paid) every entry, read once per panel (about 1.7 MB) and never polled
//   GET /api/delisted/{SYM}   (paid) one name, or "not delisted"
// Through the terminal's one reader (marketRead.js). The pure half is delistedModel.js. The list sorts by any
// header (the shared PanelTable header and Columns menu: kept with the board), newest delisting first by default;
// the search box (kept with the board too) matches a symbol's start or words in its name, sector or industry. The
// list shows 100 rows at a time with "Show more". A symbol opens its board through the kit (the chart reads its
// frozen history).
//
// WIDTH. Three columns (stock with its name under it, delisted, sector with its industry under it); the fourth,
// what happened, is hidden until shown. Cells wrap between words.
import { useEffect, useId, useMemo, useState } from 'react'
import { PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { PanelColumns, PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import Input from '../../../components/ui/Input'
import { useMarketRead } from './marketRead'
import {
  DLST_CODE, DLST_COLUMNS, DLST_DEFAULT_SORT, DLST_LIST_URL, DLST_MAX_QUERY, DLST_PAGE, DLST_SOURCE, dateWords, dlstCountLine,
  dlstFailure, dlstFilter, dlstList, dlstOne, dlstOneUrl,
} from './delistedModel'
import styles from './marketPanels.module.css'
import form from './panelForm.module.css'
import own from './seriesLine.module.css'

function Failed({ read, code, testId = 'terminal-dlst-error' }) {
  const f = read.body ? { kind: 'error', retry: true, title: 'The delisted list came back in a shape this panel cannot read.' } : dlstFailure(read.error)
  return (
    <PanelState kind={f.kind} testId={testId} title={f.title}
      action={f.retry ? <button type="button" className={styles.chip} onClick={read.retry}>Retry</button> : null}>
      {f.retry ? `That is not the same as an empty list. Retry, or run ${code} again.` : null}
    </PanelState>
  )
}

function OneName({ sym, code, inPanel }) {
  const read = useMarketRead(dlstOneUrl(sym))
  const view = useMemo(() => (read.body ? dlstOne(read.body) : null), [read.body])
  usePanelFreshness(view && view.state !== 'bad_shape' ? panelAsOf(DLST_SOURCE, null) : null)
  const wrap = (state, body) => <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-dlst" data-state={state} data-sym={sym}>{body}</div>
  if (read.loading) return wrap('loading', <PanelSkeleton label={`Looking ${sym} up in the delisted list`} testId="terminal-dlst-loading" />)
  if (!read.body || view.state === 'bad_shape') return wrap('error', <Failed read={read} code={`${sym} ${code}`} />)
  if (view.state === 'listed') {
    return wrap('listed', (
      <PanelState kind="empty" role="status" testId="terminal-dlst-listed" title={`${sym} is not on the delisted list.`}>
        It trades today, or the site has no record of it being delisted. The whole list: {code} on its own.
      </PanelState>
    ))
  }
  const r = view.row
  return wrap('delisted', (
    <section className={own.section} data-testid="terminal-dlst-one" aria-label={`${r.key}, delisted`}>
      <p className={own.headline}><span className={own.big}>{r.key}</span><span className={own.when}>{r.name || 'Name not recorded'}</span></p>
      <ul className={own.list}>
        <li data-testid="terminal-dlst-one-date">{r.date ? `Delisted ${dateWords(r.date)}.` : 'The delisting day is not recorded.'}</li>
        {r.reused ? <li data-testid="terminal-dlst-one-traded">{`It traded as ${r.traded}${r.bareLive ? `, a symbol another company or fund uses today` : ''}. The site files it as ${r.key} so the two are never mixed.`}</li> : null}
        <li>{r.sector ? `${r.sector}${r.industry ? `, ${r.industry}` : ''}` : 'Sector not recorded.'}</li>
        <li data-testid="terminal-dlst-one-reason">{r.reason ? `What happened: ${r.reason}.` : 'What happened is not recorded.'}</li>
      </ul>
      <p className={styles.muted}>{`Its chart keeps the history up to its last day; nothing streams for it. Source: ${DLST_SOURCE}.`}</p>
    </section>
  ))
}

function ListView({ code, inPanel }) {
  const read = useMarketRead(DLST_LIST_URL)
  const list = useMemo(() => (read.body ? dlstList(read.body) : null), [read.body])
  const table = usePanelTable({ columns: DLST_COLUMNS, defaultSort: DLST_DEFAULT_SORT, filters: { q: '' } })
  const q = String(table.view.filters.q || '')
  const matched = useMemo(() => (list ? dlstFilter(list.rows, q) : []), [list, q])
  const sorted = useMemo(() => table.apply(matched), [matched, table.apply]) // eslint-disable-line react-hooks/exhaustive-deps
  const [limit, setLimit] = useState(DLST_PAGE)
  const sortKey = table.sort ? `${table.sort.key}:${table.sort.dir}` : ''
  useEffect(() => { setLimit(DLST_PAGE) }, [q, sortKey])
  usePanelFreshness(list ? panelAsOf(DLST_SOURCE, null) : null)
  const id = useId()
  const wrap = (state, body) => <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-dlst" data-state={state}>{body}</div>
  if (read.loading) return wrap('loading', <PanelSkeleton label="Loading the delisted list" testId="terminal-dlst-loading" />)
  if (!list) return wrap('error', <Failed read={read} code={code} />)
  if (!list.rows.length) {
    return wrap('none', (
      <PanelState kind="empty" role="status" testId="terminal-dlst-none" title="The delisted list holds no names on this server.">
        That is the registry&apos;s answer, not a failed read.
      </PanelState>
    ))
  }
  const shown = sorted.slice(0, limit)
  return wrap('ok', (
    <>
      <div className={styles.toolbar}>
        <form className={form.form} role="search" onSubmit={(e) => e.preventDefault()} aria-label="Search the delisted list">
          <label className={form.field} htmlFor={`${id}-q`}>Search</label>
          <Input id={`${id}-q`} type="search" className={`${form.input} ${form.grow}`} value={q} maxLength={DLST_MAX_QUERY}
            autoComplete="off" spellCheck={false} placeholder="a symbol, a company, a sector"
            onChange={(e) => table.setView({ filters: { q: e.target.value.slice(0, DLST_MAX_QUERY) } })} data-testid="terminal-dlst-search" data-reload-safe="" />
        </form>
        <PanelColumns table={table} testId="terminal-dlst-columns" />
      </div>
      <p className={styles.lede} role="status" data-testid="terminal-dlst-count">{dlstCountLine({ shown: matched.length, total: list.rows.length, q })}</p>
      {list.cut ? <p className={styles.note} data-testid="terminal-dlst-cut">{`The server holds ${list.count.toLocaleString('en-US')} names and sent ${list.rows.length.toLocaleString('en-US')}.`}</p> : null}
      {list.dropped ? <p className={styles.note} data-testid="terminal-dlst-dropped">{`${list.dropped} ${list.dropped === 1 ? 'entry has' : 'entries have'} no symbol and ${list.dropped === 1 ? 'is' : 'are'} left out.`}</p> : null}
      {matched.length ? (
        <div className={styles.tableBox}>
          <table className={styles.table} data-testid="terminal-dlst-table" aria-label={`Delisted names, ${matched.length} shown`}>
            <PanelTableHead table={table} testId="terminal-dlst-head" />
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} data-testid="terminal-dlst-row" data-key={r.key}>
                  {table.shows('stock') ? (
                    <td className={styles.wrapCell}>
                      <PanelSymbol sym={r.key} className={styles.sym} />
                      {r.reused ? <span className={styles.muted}>{` traded as ${r.traded}`}</span> : null}
                      <span className={own.sub}>{r.name || 'Name not recorded'}</span>
                    </td>
                  ) : null}
                  {table.shows('date') ? <td>{r.date ? dateWords(r.date) : 'Not recorded'}</td> : null}
                  {table.shows('sector') ? (
                    <td className={styles.wrapCell}>{r.sector || 'Not recorded'}{r.industry ? <span className={own.sub}>{r.industry}</span> : null}</td>
                  ) : null}
                  {table.shows('reason') ? <td className={styles.wrapCell}>{r.reason || 'Not recorded'}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <PanelState kind="empty" role="status" testId="terminal-dlst-no-match" title={`No delisted name matches "${q.trim()}".`}>
          The search matches the start of a symbol, or words in a name, sector or industry.
        </PanelState>
      )}
      {sorted.length > limit ? (
        <p className={styles.muted} data-testid="terminal-dlst-more">
          {`Showing the first ${limit.toLocaleString('en-US')} of ${sorted.length.toLocaleString('en-US')}. `}
          <button type="button" className={styles.chip} onClick={() => setLimit((n) => n + DLST_PAGE)} data-testid="terminal-dlst-more-btn">Show {DLST_PAGE} more</button>
        </p>
      ) : null}
      <p className={styles.muted} data-testid="terminal-dlst-method">
        {`Source: ${DLST_SOURCE}: US common stocks delisted since 2004, plus a few older names. A symbol reused by a later company is filed under its own key (BSC-OLD for Bear Stearns). One name: type it first, like LEH ${code}.`}
      </p>
    </>
  ))
}

export default function DelistedPanel({ sym }) {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || DLST_CODE
  const s = String(sym || '').trim().toUpperCase()
  return s ? <OneName key={s} sym={s} code={code} inPanel={inPanel} /> : <ListView code={code} inPanel={inPanel} />
}
