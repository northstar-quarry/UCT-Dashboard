// "Create" in the top bar: say what you want in plain words, read the plan, take out what you do not want, put it on
// the board. Nothing on the board changes until then. The next sentence changes the plan ("only above the 50-day").
import { useEffect, useMemo, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import Checkbox from '../../../components/ui/Checkbox'
import Input from '../../../components/ui/Input'
import Textarea from '../../../components/ui/Textarea'
import { COLUMN_DEFS } from '../columnDefs'
import { capToTopN } from '../focus/counts'
import DataReceipt from '../focus/DataReceipt'
import { emptyReason, presenceKeys, reasonBody, usePresence } from '../focus/emptyReason'
import { fmtChg } from '../focus/rowNumbers'
import { DESCRIBE_BUSY, DESCRIBE_DOWN } from '../focus/useDescribe'
import useScreenerMeta from '../hooks/useScreenerMeta'
import useScreenerScan from '../hooks/useScreenerScan'
import { optionsFrom, sayWidget } from './analysis/asks'
import { readFields } from './analysis/fields'
import { useScreens } from './analysis/useList'
import { aboutPlan, afterCut, isItself, listOptions, onList, onNamed, onlyOf, openScreen, partOf, planParts, planSpec } from './createPlan'
import { useBus } from './screenBus'
import { MENU_TYPES, RESULTS, typeMeta, typeName } from './widgetTypes'
import css from './Create.module.css'

const EXAMPLES = [
  'Top 20 semiconductors by RS, close to their highs',
  'Profitable growers reporting earnings this week',
  'Liquid stocks pulling back to a rising 21-day average on low volume',
  'Heavily shorted stocks up on big volume today, with short interest and float',
  'Median RS rank of my list by sector',
  'Stocks that crossed the 50-day, then went quiet within 10 days',
]
const SAID = { [DESCRIBE_DOWN]: 'Create is not available on your account right now.', [DESCRIBE_BUSY]: 'That could not be answered just now. Try again shortly.' }
const WIDGETS = MENU_TYPES.map(type => ({ type, name: typeName(type).slice(0, 60), about: String(typeMeta(type).blurb || '').slice(0, 240) }))
const NONE = new Set()

/** What it may change is the list in use, as the bus has it. `place`: { fits(type), newList(options), add(type, options), formula(words) }. */
export default function CreatePanel({ open, onClose, bus, door, place }) {
  const list = useBus(bus, b => (open ? b.get(b.main()) : null))
  const [text, setText] = useState('')
  const [plans, setPlans] = useState([]) // the plan on show is the last; "Back" goes to the one before
  const [out, setOut] = useState(NONE) // the parts taken out of it
  const [name, setName] = useState('')
  const [asTable, setAsTable] = useState(false)
  const box = useRef(null), asking = useRef(null)
  const { meta } = useScreenerMeta()
  const fields = useMemo(() => readFields(meta), [meta])
  const { names, find } = useScreens()
  const plan = plans.at(-1)?.plan || null
  const spec = useMemo(() => planSpec(plan, out), [plan, out])
  const only = useMemo(() => onlyOf(plan, out), [plan, out])
  const parts = useMemo(() => (plan?.spec ? planParts(plan, meta) : []), [plan, meta])
  useEffect(() => { if (open) box.current?.focus() }, [open])
  useEffect(() => () => asking.current?.abort(), [])

  const show = p => { setOut(NONE); setName(p?.name || ''); setAsTable(!!p?.as_table) }
  const ask = async words => {
    const said = words.trim()
    if (!said || door.busy) return
    // "Only above the 50-day" is about the plan on show; with none, about the open list.
    const onShow = plan?.kind === 'screen' && spec, now = !onShow && list ? list.acts.specNow() : null
    const about = onShow ? openScreen(name || plan.name, spec, plan.columns) : now ? openScreen(list.screenName, now[0], now[1]) : null
    const had = onShow ? only : now?.[2]?.filters
    asking.current = new AbortController()
    const read = await door.run(said, { screen: about, widgets: WIDGETS, screens: names, signal: asking.current.signal })
    if (!read) return
    const next = afterCut(onList(onNamed(read, find), list?.screenName), about, had)
    // A change to a plan that is itself new is still new; one that changed the open list still changes it.
    const from = plan?.kind === 'screen' ? plan.from_open && next.from_open : next.from_open
    const kept = next.kind === 'cannot' ? next : { ...next, from_open: from, columns: next.columns?.length || !next.from_open ? next.columns : plan?.columns || [] }
    setPlans(all => [...all, { said, plan: kept }])
    show(kept)
    setText('')
  }
  const back = () => { const rest = plans.slice(0, -1); setPlans(rest); show(rest.at(-1)?.plan); box.current?.focus() }
  const done = fn => { fn(); setPlans([]); show(null); onClose() }
  const flip = id => setOut(was => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next })

  const title = name.trim() || plan?.name || 'My screen'
  const columns = plan?.columns || []
  const about = plan ? aboutPlan(plan, spec, title, out) : null // a screen of its own, or null for the list in use
  const options = plan?.kind === 'widget' ? optionsFrom(plan.widget, plan, about, fields) : null
  const openNew = { label: 'Open as a new list', off: !place.fits(RESULTS), run: () => place.newList(listOptions(plan, about, asTable, meta, out)) }
  const part = partOf(plan, meta, out)
  const intoOpen = list && { label: plan?.from_open ? `${part && !out.size ? 'Show only these in' : 'Change'} ${list.screenName}` : `Open in place of ${list.screenName}`,
    run: () => list.acts.place({ spec: about.spec, item: plan.from_open ? null : { id: about.id, name: about.name, kind: about.kind }, columns: asTable ? columns : null, part }) }
  const choices = !plan ? [] : {
    screen: () => (!spec ? [] : plan.from_open && intoOpen ? [intoOpen, openNew] : [openNew, intoOpen]),
    columns: () => (list ? [{ label: `Show ${columns.length === 1 ? 'it' : 'them'} in ${list.screenName}`, run: () => list.acts.place({ add: columns }) }] : []),
    widget: () => [{ label: `Add ${typeName(plan.widget)}`, off: !place.fits(plan.widget) || (!!plan.spec && !spec), run: () => (plan.widget === RESULTS && spec ? openNew.run() : place.add(plan.widget, options)) }],
    formula: () => [{ label: 'Build the formula', run: () => place.formula(plan.formula) }],
  }[plan.kind]?.().filter(Boolean) || []
  const crowded = choices.some(c => c.off)

  return (
    <Sheet open={open} onClose={onClose} variant="auto" title="Create" ariaLabel="Create" maxWidth={600}>
      <div className={css.create} data-screen-create="">
        <form className={css.ask} onSubmit={e => { e.preventDefault(); ask(text) }}>
          <Textarea ref={box} className={css.box} rows={2} maxLength={600} aria-label="What do you want to see?" value={text} onChange={e => setText(e.target.value)}
            placeholder={plan ? 'Change it: "only above the 50-day", "top 10", "drop the price rule"' : 'Describe a list, a column or a widget'}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(text) } }} />
          <div className={css.line}>
            <span className={css.hint}>{door.busy ? 'Reading your words' : !plan && list ? `You can also change ${list.screenName}: "now only tech".` : plans.length > 1 && <button type="button" className={css.link} onClick={back}>Back to the plan before</button>}</span>
            {door.busy ? <button type="button" className={css.quiet} onClick={() => asking.current?.abort()}>Stop</button>
              : <button type="submit" className={plan ? css.quiet : css.main} disabled={!text.trim()}>{plan ? 'Change the plan' : 'Show the plan'}</button>}
          </div>
        </form>
        {door.error && !door.busy && <p className={css.problem} role="alert">{SAID[door.error] || door.error}</p>}
        {!plan && !door.busy && (
          <ul className={css.examples} aria-label="Examples">
            {EXAMPLES.map(x => <li key={x}><button type="button" onClick={() => ask(x)}>{x}</button></li>)}
          </ul>
        )}
        {plan && (
          <section className={css.plan} aria-label="The plan" aria-busy={door.busy}>
            <p className={css.asked}>&ldquo;{plans.at(-1).said}&rdquo;</p>
            {plan.kind === 'cannot' && <p className={css.words}>{plan.say}</p>}
            {plan.kind === 'formula' && <><p className={css.words}>This needs a formula of its own: {plan.formula}</p><p className={css.note}>A formula is checked on every stock after the close, so its list fills after the next nightly run.</p></>}
            {plan.kind === 'widget' && (options
              ? <p className={css.words}><b>{typeName(plan.widget)}</b> {sayWidget(plan.widget, options, fields)}{` · ${options.of?.name || list?.screenName || 'The list in use'}`}</p>
              : <p className={css.words}><b>{typeName(plan.widget)}</b> {typeMeta(plan.widget).blurb}</p>)}
            {plan.kind === 'columns' && <p className={css.words}>{columns.map(c => COLUMN_DEFS[c]?.label || c).join(', ')}</p>}
            {plan.spec && (
              <>
                {!plan.from_open && !isItself(plan, out) && <Input className={css.name} aria-label="Name" maxLength={60} value={name} placeholder={plan.name} onChange={e => setName(e.target.value)} />}
                {/* its own for each plan: the last plan's count and stocks never stand under this one's name */}
                <Matches key={plans.length} spec={spec} only={only} meta={meta} />
                {!(plan.kind === 'widget' && plan.item) && (
                  <ul className={css.parts} aria-label="What it looks for">
                    {parts.map(p => <Part key={p.id} on={!out.has(p.id)} onFlip={() => flip(p.id)} text={p.text} sub={p.sub} />)}
                  </ul>
                )}
                {plan.kind === 'screen' && columns.length > 0 && (
                  <label className={css.table}><Checkbox checked={asTable} onChange={() => setAsTable(v => !v)} /><span>As a table with {columns.map(c => COLUMN_DEFS[c]?.label || c).join(', ')}</span></label>
                )}
              </>
            )}
            {plan.notes?.length > 0 && <ul className={css.notes} aria-label="How it was read">{plan.notes.map(n => <li key={n}>{n}</li>)}</ul>}
            {crowded && <p className={css.note}>There is no room on this board for another widget. Close one, or open another board.</p>}
            {choices.length > 0 && (
              <div className={css.choices}>
                {choices.map((c, i) => <button key={c.label} type="button" className={i ? css.quiet : css.main} disabled={!!c.off || door.busy} onClick={() => done(c.run)}>{c.label}</button>)}
              </div>
            )}
          </section>
        )}
      </div>
    </Sheet>
  )
}

function Part({ on, onFlip, text, sub = [] }) {
  return (
    <li className={css.part} data-out={on ? undefined : ''}>
      <label><Checkbox checked={on} onChange={onFlip} /><span>{text}{sub.map((s, i) => <span key={i} className={css.sub}>{s}</span>)}</span></label>
    </li>
  )
}

// How many stocks the plan finds right now, and the first of them.
function Matches({ spec, only, meta }) {
  const asked = useMemo(() => (spec ? { ...spec, ...(only.length ? { only } : {}), columns: ['price', 'chg_pct_1d'], page: 1, page_size: 8 } : null), [spec, only])
  const { result, answeredSpec, isLoading, error } = useScreenerScan(asked, { leading: true })
  const none = !!result && result.total === 0
  // A zero the data caused (live volume before 9:45) is said as that, as the list itself would say it.
  const needs = presenceKeys(spec, meta, { liveOnly: true })
  const presence = usePresence(needs, none)
  const checking = none && needs.some(k => presence[k] === undefined)
  const why = none ? reasonBody(emptyReason({ spec, meta, presence, coverage: result.coverage, liveOnly: true }) || null, result.coverage) : null
  if (!spec) return <p className={css.count} role="status">Keep at least one part.</p>
  if (error) return <p className={css.count} role="status">{error.status === 400 ? 'The Screener cannot run all of this together. Take a part out.' : 'This plan could not be run just now.'}</p>
  const fresh = result && answeredSpec === asked
  if (!result) return <p className={css.count} role="status">Counting the stocks it finds</p>
  const n = capToTopN(result.total, spec)
  return (
    <div className={css.found} aria-busy={isLoading || !fresh}>
      <div className={css.tally}>
      <p className={css.count} role="status">{n === 0 ? checking ? 'Checking why no stock passes' : why || 'No stock passes all of this right now. Take a part out to loosen it.' : <><b>{n.toLocaleString('en-US')}</b> {n === 1 ? 'stock' : 'stocks'} right now</>}</p>
      <DataReceipt snapshotDate={result.snapshot_date} live={result.snapshot?.live} premarket={result.snapshot?.premarket} coverage={result.coverage} />
      </div>
      {n > 0 && <ol className={css.first} aria-label="The first of them">{result.rows.slice(0, Math.min(n, 8)).map(r => <li key={r.ticker}><b>{r.ticker}</b> <span data-way={r.chg_pct_1d > 0 ? 'up' : r.chg_pct_1d < 0 ? 'down' : undefined}>{fmtChg(r.chg_pct_1d)}</span></li>)}</ol>}
    </div>
  )
}
