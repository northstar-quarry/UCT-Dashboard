// "Create" in the top bar: say what you want in plain words, read the plan, take out what you do not want, put it on
// the board. Nothing on the board changes until then. The next sentence changes the plan ("only above the 50-day").
import { useEffect, useMemo, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import Checkbox from '../../../components/ui/Checkbox'
import Input from '../../../components/ui/Input'
import Textarea from '../../../components/ui/Textarea'
import UIcon from '../../../components/ui/UIcon'
import { COLUMN_DEFS } from '../columnDefs'
import { fmtDay } from '../../charts/widgets/scanLibrary'
import { capToTopN } from '../focus/counts'
import DataReceipt from '../focus/DataReceipt'
import { emptyReason, presenceKeys, reasonBody, usePresence } from '../focus/emptyReason'
import { plainColumnLabel } from '../focus/plainWords'
import { fmtChg } from '../focus/rowNumbers'
import { DESCRIBE_BUSY, DESCRIBE_DOWN } from '../focus/useDescribe'
import useScreenerMeta from '../hooks/useScreenerMeta'
import useScreenerScan from '../hooks/useScreenerScan'
import { optionsFrom, sayWidget } from './analysis/asks'
import { labelOf, readFields } from './analysis/fields'
import { useScreens } from './analysis/useList'
import { keepRules } from './createApi'
import OwnProgress from './OwnProgress'
import { cleanOptions, sayOptions } from './options/asks'
import { rulesIn } from '../focus/ownRules'
import { useOwnRules } from './useOwnRules'
import Facts from '../focus/Facts'
import BoardPicture from './BoardPicture'
import { boardFrom, boardSaid, listsOf, ontoBoard, setTo, wholeBoard, widgetsLeft } from './boardPlan'
import { aboutPlan, afterCut, isItself, leftOf, listOptions, onList, onNamed, onlyOf, openScreen, partOf, planParts, planSpec, shownSo } from './createPlan'
import { useBus } from './screenBus'
import { MENU_TYPES, RESULTS, isOptionType, typeMeta, typeName, typesFor } from './widgetTypes'
import css from './Create.module.css'
import frame from './Window.module.css'

const EXAMPLES = [
  'A biotech board: the strongest stocks, a heat map, a chart and the news',
  'Top 20 semiconductors by RS, close to their highs',
  'Up 30% in 3 months, then 5 tight days near the high',
  'First weekly close above the 10-week average after 3 months below it',
  'Heavily shorted stocks up on big volume today, with short interest and float',
  'Median RS rank of my list by sector',
  'How many stocks gapped up each day over the last 6 months',
  'Crossed above the 50-day in the last 15 days, then 3 days of volume below its average',
]
const OPTION_EXAMPLES = [
  'NVDA calls 30 to 60 days out, no more than 10% above the price',
  'Puts with IV over 80%, two weeks to two months out, open interest over 1,000',
  'Stocks whose options traded far more than usual, mostly calls',
  'Where implied volatility is lowest in its own range',
  'An options board for TSLA: contracts, open interest, a chart and the news',
  'Calls under $1 on the strongest semiconductors, with the list and a chart',
  'Contracts opened since the day before, puts only',
]
const SAID = { [DESCRIBE_DOWN]: 'Create is not available on your account right now.', [DESCRIBE_BUSY]: 'That could not be answered just now. Try again shortly.' }
const widgetsOf = types => types.map(type => ({ type, name: typeMeta(type).label.slice(0, 60), about: String(typeMeta(type).blurb || '').slice(0, 240) }))
const NONE = new Set(), NONE_OF_IT = []
const onOptions = plan => plan?.kind === 'widget' && isOptionType(plan.widget)
/** What one widget of a board plan will show, in a line; which list it is about, when the board has more than one. */
function saysOn(w, plan, lists, has) {
  const about = lists[w.of_list - 1]?.name, many = lists.filter(Boolean).length > 1
  if (w.widget === RESULTS) return about || 'The first of your screens'
  const set = setTo(plan, w, lists, has) || {}
  if (isOptionType(w.widget)) return sayOptions(w.widget, set, w.stock, about)
  const said = sayWidget(w.widget, set, has.fields)
  return [said || (many && about ? '' : typeMeta(w.widget).blurb.replace(/\.$/, '')), many && about].filter(Boolean).join(' · ')
}
const ROWS_SAID = { charts: 'As charts, a small one for each stock', list: 'As a plain list' }
const LATER = { charts: ' The charts are there when you go back to today.', table: ' The table is there when you go back to today.' }
/** A past day has a list of its own (PastDay.jsx): said when the plan asks for something that list does not do. */
const ofPast = (rows, only) => (LATER[rows] || only.length ? `A past day is the whole screen, in a list of its own.${LATER[rows] || ''}` : '')
const named = (columns, fields) => columns.map(c => (fields.of(c) ? labelOf(fields.of(c)) : plainColumnLabel(c) || COLUMN_DEFS[c]?.label || c)).join(', ')

/** What it may change is the list in use, as the bus has it. `place`: { fits(type), newList(options), add(type, options), formula(words),
 *  newBoard(board) and roomForBoard, say?(note), done?() }. `tier`: whose boards this page has.
 *  `types`: the widgets this page can draw. `start`: words to read as it is made (a new key makes it anew). `options`: the
 *  boards about options are in front, so what it offers to begin with is about them. */
export default function CreatePanel({ open, onClose, bus, door, place, types = MENU_TYPES, tier = 'desktop', start = null, options: aboutOptions = false }) {
  const list = useBus(bus, b => (open ? b.get(b.main()) : null))
  const [text, setText] = useState('')
  const [plans, setPlans] = useState([]) // the plan on show is the last; "Back" goes to the one before
  const [out, setOut] = useState(NONE) // the parts taken out of it
  const [name, setName] = useState('')
  const [rows, setRows] = useState(null) // how the list draws them: null, 'table', 'charts' or 'list'
  const [day, setDay] = useState(null) // the past day it is on
  const box = useRef(null), asking = useRef(null)
  const { meta, reread } = useScreenerMeta()
  const fields = useMemo(() => readFields(meta), [meta])
  const { names, find } = useScreens()
  const plan = plans.at(-1)?.plan || null
  const spec = useMemo(() => planSpec(plan, out), [plan, out])
  const only = useMemo(() => onlyOf(plan, out), [plan, out])
  const parts = useMemo(() => (plan?.spec ? planParts(plan, meta) : []), [plan, meta])
  const board = useMemo(() => (plan?.kind === 'board' ? boardFrom(plan, name.trim() || plan.name, { fields, meta, out, types: typesFor(tier), tier }) : null), [plan, name, fields, meta, out, tier])
  useEffect(() => { if (open) box.current?.focus() }, [open])
  useEffect(() => () => asking.current?.abort(), [])

  const show = p => { setOut(NONE); setName(p?.name || ''); setRows(p?.rows || null); setDay(p?.day || null) }
  const ask = async words => {
    const said = words.trim()
    if (!said || door.busy) return
    setText(words) // an example, or words handed over: in the box until they are read, so a failure loses none
    // "Only above the 50-day" is about the plan on show; with none, about the open list.
    const shown = plan?.kind === 'board' ? { ...leftOf(plan, out), name: name || plan.name } : null
    const onShow = (plan?.kind === 'screen' || shown) && spec, now = !onShow && list ? list.acts.specNow() : null
    const about = onShow ? openScreen(name || plan.name, spec, plan.columns) : now ? openScreen(list.screenName, now[0], now[1]) : null
    const had = onShow ? only : now?.[2]?.filters
    asking.current = new AbortController()
    const read = await door.run(said, { screen: about, widgets: widgetsOf(types), screens: names, board: shown && boardSaid(shown), widget: onOptions(plan) ? { widget: plan.widget, options: cleanOptions(plan.widget, plan.options), stock: plan.stock } : null, signal: asking.current.signal })
    if (!read) return
    if (shown || read.kind === 'board') {
      const known = onNamed(read, find)
      // The best few of the plan's own list stay those few, as they do for a plan that is only a list.
      const cut = known.kind === 'cannot' || !onShow ? known : { ...afterCut({ ...known, kind: 'screen' }, about, had), kind: known.kind }
      const next = cut.kind === 'cannot' ? cut : shown ? ontoBoard(shown, cut) : cut.from_open && !cut.spec && onShow ? { ...leftOf(plan, out), ...cut, listName: name || plan.name } : cut
      const open = now && { name: list.screenName, spec: now[0], item: !list.edited && list.current?.spec ? { id: list.current.id, name: list.current.name, kind: list.current.kind, spec: list.current.spec } : null }
      if (next) return take(said, next.kind === 'board' ? wholeBoard(next, open) : next)
    }
    if (onShow && read.kind === 'columns') return take(said, shownSo({ ...leftOf(plan, out), name: name || plan.name, rows, day }, read))
    const next = afterCut(onList(onNamed(read, find), list?.screenName), about, had)
    // A change to a plan that is itself new is still new; one that changed the open list still changes it.
    const from = plan?.kind === 'screen' ? plan.from_open && next.from_open : next.from_open
    const still = onShow && next.from_open // the plan on show with a rule more or less is still shown the way it was
    take(said, next.kind === 'cannot' ? next : { ...next, from_open: from, columns: next.columns?.length || !next.from_open ? next.columns : plan?.columns || [], rows: next.rows || (still ? rows : null), day: next.day || (still ? day : null) })
  }
  const take = (said, next) => { setPlans(all => [...all, { said, plan: next }]); show(next); setText('') }
  const back = () => { const rest = plans.slice(0, -1); setPlans(rest); show(rest.at(-1)?.plan); box.current?.focus() }
  const done = fn => { fn(); keepOwn(rulesIn(spec?.filters, only, ...theirs.slice(1).map(l => l?.spec?.filters))); setPlans([]); show(null); onClose(); place.done?.() }
  // The rules written for a list that was placed go among the member's saved scans: they run every night, and another list can use them.
  const keepOwn = async rules => {
    if (!rules.length) return
    let kept = null
    try { kept = await keepRules(rules) } catch { /* said below */ }
    const lost = kept ? kept.find(r => !r.saved) : { handle: rules[0].handle }
    if (lost) place.say?.(`${rules.find(r => r.handle === lost.handle)?.name || 'This scan'} works in its list, but it is not among your saved scans. ${lost.why || 'Saving it failed.'}`)
    if (kept?.some(r => r.saved)) reread().catch(() => {})
  }
  const flip = id => setOut(was => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next })
  useEffect(() => { if (start) ask(start) }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, as it is made

  const title = name.trim() || plan?.name || 'My screen'
  const columns = plan?.columns || []
  const about = plan ? aboutPlan(plan, spec, title, out) : null // a screen of its own, or null for the list in use
  const ofOptions = onOptions(plan)
  const options = ofOptions ? cleanOptions(plan.widget, plan.options) : plan?.kind === 'widget' ? optionsFrom(plan.widget, plan, about, fields) : null
  const openNew = { label: 'Open as a new list', off: !place.fits(RESULTS), run: () => place.newList(listOptions(plan, about, { rows, day }, meta, out)) }
  const part = day ? null : partOf(plan, meta, out)
  const intoOpen = list && { label: plan?.from_open ? `${part && !out.size ? 'Show only these in' : 'Change'} ${list.screenName}` : `Open in place of ${list.screenName}`,
    run: () => list.acts.place({ spec: about.spec, item: plan.from_open ? null : { id: about.id, name: about.name, kind: about.kind }, columns: rows === 'table' ? columns : null, rows, part, day: plan.from_open ? day || undefined : day }) }
  const choices = !plan ? [] : {
    screen: () => (!spec ? [] : plan.from_open && intoOpen ? [intoOpen, openNew] : [openNew, intoOpen]),
    columns: () => (list ? [{ label: rows === 'table' && !day ? `Show ${columns.length === 1 ? 'it' : 'them'} in ${list.screenName}` : `Change ${list.screenName}`, run: () => list.acts.place({ add: columns, rows, day: day || undefined }) }] : []),
    widget: () => [{ label: `Add ${typeName(plan.widget)}`, off: !place.fits(plan.widget) || (!!plan.spec && !spec), run: () => (plan.widget === RESULTS && spec ? openNew.run() : place.add(plan.widget, options, plan.stock)) }],
    formula: () => [{ label: 'Build the formula', run: () => place.formula(plan.formula) }],
  }[plan.kind]?.().filter(Boolean) || []
  if (plan?.kind === 'board') choices.push({ label: 'Make this board', off: !board || !place.roomForBoard, run: () => place.newBoard(board) })
  const onBoard = plan?.kind === 'board' ? widgetsLeft(plan) : [], theirs = plan?.kind === 'board' ? listsOf(plan, out, title) : []
  const crowded = plan?.kind !== 'board' && choices.some(c => c.off)
  const changes = plan?.kind === 'screen' || plan?.kind === 'board' || ofOptions // any other answer is not what the next sentence is about (ask)
  const send = changes ? 'Change the plan' : 'Show the plan'
  const hint = door.busy ? 'Reading your words' : !plan && aboutOptions ? 'Option prices and open interest are from the last close.' : !plan && list ? `You can also change ${list.screenName}: "now only tech".`
    : plans.length > 1 ? <button type="button" className={css.link} onClick={back}>Back to the plan before</button> : null

  return (
    <Sheet open={open} onClose={onClose} variant="auto" className={`${frame.window} ${frame.fromTop}`} title="Create" ariaLabel="Create" maxWidth={600}>
      <div className={css.create} data-screen-create="">
        <form className={css.ask} onSubmit={e => { e.preventDefault(); ask(text) }}>
          <div className={css.field}>
          <UIcon name="sparkle" size={16} gold={false} className={css.spark} />
          <Textarea ref={box} className={css.box} rows={1} maxLength={600} aria-label="What do you want to see?" value={text} onChange={e => setText(e.target.value)}
            placeholder={ofOptions ? 'Change it: "only puts", "under $2", "30 to 60 days"' : changes ? 'Change it: "only above the 50-day", "top 10", "drop the price rule"' : aboutOptions ? 'Describe the contracts, or a whole board' : 'Describe any scan, board, column or widget'}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(text) } }} />
          {door.busy ? <button type="button" className={css.quiet} onClick={() => asking.current?.abort()}>Stop</button>
            : <button type="submit" className={css.send} disabled={!text.trim()} aria-label={send} title={send}><SendArrow /></button>}
          </div>
          {hint && <p className={css.hint}>{hint}</p>}
        </form>
        {door.error && !door.busy && <p className={css.problem} role="alert">{SAID[door.error] || door.error}</p>}
        {!plan && (
          <ul className={css.examples} aria-label="Examples">
            {(aboutOptions ? OPTION_EXAMPLES : EXAMPLES).map(x => <li key={x}><button type="button" disabled={door.busy} onClick={() => ask(x)}>{x}</button></li>)}
          </ul>
        )}
        {plan && (
          <section className={css.plan} aria-label="The plan" aria-busy={door.busy}>
            <p className={css.asked}>&ldquo;{plans.at(-1).said}&rdquo;</p>
            {plan.kind === 'cannot' && <p className={css.words}>{plan.say}</p>}
            {plan.kind === 'formula' && <><p className={css.words}>This needs a formula of its own: {plan.formula}</p><p className={css.note}>A formula is checked on every stock after the close, so its list fills after the next nightly run.</p></>}
            {ofOptions && <><p className={css.words}><b>{typeName(plan.widget)}</b> <span className={css.sub}>{sayOptions(plan.widget, options, plan.stock, list?.screenName)}</span></p><p className={css.note}>From the options log of the last close, not live.</p></>}
            {plan.kind === 'widget' && !ofOptions && (options
              ? <p className={css.words}><b>{typeName(plan.widget)}</b> <span className={css.sub}><Facts text={`${sayWidget(plan.widget, options, fields)} · ${options.of?.name || list?.screenName || 'The list in use'}`} /></span></p>
              : <p className={css.words}><b>{typeName(plan.widget)}</b> <span className={css.sub}>{typeMeta(plan.widget).blurb}</span></p>)}
            {plan.kind === 'columns' && <p className={css.words}><b>{columns.length ? `Column${columns.length === 1 ? '' : 's'} to show` : 'How the list is shown'}</b> <span className={css.sub}><Facts text={[named(columns, fields), ROWS_SAID[rows], day && `As it was on ${fmtDay(day)}`].filter(Boolean).join(' · ')} /></span></p>}
            {plan.kind === 'columns' && day && ofPast(rows, only) && <p className={css.note}>{ofPast(rows, only)}</p>}
            {plan.kind === 'board' && (
              <>
                <Input className={css.name} aria-label="Name" maxLength={40} value={name} placeholder={plan.name} onChange={e => setName(e.target.value)} />
                <div className={css.board}>
                  {board && <div className={css.small}><BoardPicture widgets={board.widgets} phone={tier === 'phone'} /></div>}
                  <ul className={css.parts} aria-label="On the board">
                    {onBoard.map(w => <Part key={w.id} on={!out.has(w.id)} onFlip={() => flip(w.id)} text={<><b>{typeName(w.widget)}</b> <span className={css.about}><Facts text={saysOn(w, plan, theirs, { fields, meta, out })} /></span></>} />)}
                  </ul>
                </div>
                {!board && <p className={css.note}>{onBoard.some(w => !out.has(w.id)) ? 'These do not fit on one board together. Take one out.' : 'Keep at least one widget.'}</p>}
                {!place.roomForBoard && <p className={css.note}>You have the most boards there can be. Delete one first.</p>}
                {theirs[0] && <h3 className={css.head}>{theirs[0].name}</h3>}
              </>
            )}
            {plan.spec && (
              <>
                {plan.kind !== 'board' && !plan.from_open && !isItself(plan, out) && <Input className={css.name} aria-label="Name" maxLength={60} value={name} placeholder={plan.name} onChange={e => setName(e.target.value)} />}
                {/* its own for each plan: the last plan's count and stocks never stand under this one's name */}
                {day ? <p className={css.count}>{`The list of ${fmtDay(day, true)} is looked up when it opens. ${ofPast(rows, only)}`}</p> : <Found key={plans.length} spec={spec} only={only} meta={meta} />}
                {!(plan.kind === 'widget' && plan.item) && (
                  <ul className={css.parts} aria-label="What it looks for">
                    {parts.map(p => <Part key={p.id} on={!out.has(p.id)} onFlip={() => flip(p.id)} text={p.text} sub={p.sub} />)}
                  </ul>
                )}
                {plan.kind === 'screen' && [
                  columns.length > 0 && ['table', `As a table: ${named(columns, fields)}`, rows === 'table', () => setRows(v => (v === 'table' ? null : 'table'))],
                  plan.rows === 'charts' && ['charts', ROWS_SAID.charts, rows === 'charts', () => setRows(v => (v === 'charts' ? null : 'charts'))],
                  plan.day && ['day', `As it was on ${fmtDay(plan.day)}`, !!day, () => setDay(d => (d ? null : plan.day))],
                ].filter(Boolean).map(([key, words, on, flipIt]) => <label key={key} className={css.table}><Checkbox checked={on} onChange={flipIt} /><span>{words}</span></label>)}
              </>
            )}
            {(plan.more || []).map((m, i) => theirs[i + 1] && (
              <div key={i} className={css.also}>
                <h3 className={css.head}>{theirs[i + 1].name}</h3>
                <Found key={`${plans.length} ${i}`} spec={theirs[i + 1].spec} only={NONE_OF_IT} meta={meta} />
                {!m.item && <ul className={css.words}>{planParts(m, meta).map(p => <li key={p.id}>{p.text}{p.sub.map((s, j) => <span key={j} className={css.sub}>{s}</span>)}</li>)}</ul>}
              </div>
            ))}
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

// The arrow Chart settings' own plain-words bar has (ChartSettingsIndicators.jsx).
const SendArrow = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" /></svg>

function Part({ on, onFlip, text, sub = [] }) {
  return (
    <li className={css.part} data-out={on ? undefined : ''}>
      <label><Checkbox checked={on} onChange={onFlip} /><span>{text}{sub.map((s, i) => <span key={i} className={css.sub}>{s}</span>)}</span></label>
    </li>
  )
}

// Rules in the member's own words are checked on every stock first; then the plan is counted like any other.
function Found({ spec, only, meta }) {
  const rules = useMemo(() => rulesIn(spec?.filters, only), [spec, only])
  const run = useOwnRules(rules)
  const [asks, setAsks] = useState(0)
  if (!run.done) return <OwnProgress run={run} />
  return <><Matches key={asks} spec={spec} only={only} meta={meta} onAgain={() => setAsks(n => n + 1)} />{run.day && <p className={css.note}>{`${rules.length > 1 ? 'These rules are' : 'This rule is'} checked on daily closes, last on ${fmtDay(isoOf(run.day), true)}.`}{run.unsure && ` ${run.unsure}`}</p>}</>
}
const isoOf = day => String(day).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')

// How many stocks the plan finds right now, and the first of them.
function Matches({ spec, only, meta, onAgain }) {
  const asked = useMemo(() => (spec ? { ...spec, ...(only.length ? { only } : {}), columns: ['price', 'chg_pct_1d'], page: 1, page_size: 8 } : null), [spec, only])
  const { result, answeredSpec, isLoading, error } = useScreenerScan(asked, { leading: true })
  const none = !!result && result.total === 0
  // A zero the data caused (live volume before 9:45) is said as that, as the list itself would say it.
  const needs = presenceKeys(spec, meta, { liveOnly: true })
  const presence = usePresence(needs, none)
  const checking = none && needs.some(k => presence[k] === undefined)
  const why = none ? reasonBody(emptyReason({ spec, meta, presence, coverage: result.coverage, liveOnly: true }) || null, result.coverage) : null
  if (!spec) return <p className={css.count} role="status">Keep at least one part.</p>
  if (error) return <p className={css.count} role="status">{error.status === 400 ? 'The Screener cannot run all of this together. Take a part out.' : <>This plan could not be run just now. <button type="button" className={css.link} onClick={onAgain}>Try again</button></>}</p>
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
