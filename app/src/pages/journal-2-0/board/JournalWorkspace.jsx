// The Journal as a workspace of boards (dark behind `journal_workspace_enabled`). This page is the
// shell: the boards' tabs, the filter bar every widget follows, Customize, the widget picker and a
// widget's own settings. boardModel.js holds the rules, useJournalBoards.js the saved state, and
// useBoardData.js loads a whole board in one request.
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useLongPressBinder } from '../../../components/mobile/useLongPress'
import { useNavigate } from 'react-router-dom'
import { AuthContext } from '../../../context/AuthContext'
import useSWR from 'swr'
import { useIsPhone, useIsTablet } from '../../../hooks/useBreakpoint'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import { DEFS_URL, getJson } from '../lib/builtWidgets'
import { MAX_BOARDS, MAX_NAME, MAX_TITLE, MAX_WIDGETS, isDocked, isFloating, isPlaced, stripScroll, tabsOf } from './boardModel'
import { GROUPS, RANGES, TYPES as TYPE_SIZES, WIDGET_LIST, searchWidgets, widgetDef, widgetTitle } from './widgetRegistry'
import { SAVED_GROUP, SAVED_TYPE } from './parts'
import { LOOK_FROM_OPTIONS, LOOK_KEYS, OPEN_ON, PALETTES, SESSION_NAMES, isCustom, lookOf, stored } from './workspaceSettings'
import useJournalLook from './journalLook'
// The Charts board's look system, shared as is: its stylesheet (data-dn-* hooks), its settings page and their contexts.
import '../../charts/density/boardDensity.css'
import BoardPage from '../../charts/density/BoardPage'
import { WidgetLookContext } from '../../charts/density/WidgetSettingsSection'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import ms from '../../../components/chart/ChartSettingsModal.module.css'
import WorkspaceShotButton from '../../charts/WorkspaceShotButton'
import { isDesktopApp } from '../../../lib/desktopBridge'
import { loadCatalog, loadWidgetList, newIdempotencyKey, onWidgetsChanged, postJson } from '../lib/builtWidgets'
import { PRESETS } from './presets'
import { CLEARED, LISTS, SIDES, cleanSymbol, filterCount, toggled, viewOf } from './filters'
import useJournalBoards from './useJournalBoards'
import useBoardData from './useBoardData'
import JournalBoard, { EXAMPLE_HINT } from './JournalBoard'
import { groupsFor, lookOf as lookOfWidget, storedLook, kindOf, RESET_LOOK } from './widgetLook'
import UIcon from '../../../components/ui/UIcon'
import ColorPicker from '../../../components/chart/ColorPicker'
import ChartThemesModal from '../../../components/chart/ChartThemesModal'
import { CHART_THEME_BY_ID } from '../../../components/chart/chartThemes'
import { LAYOUT_SETTINGS, RESET_COLOURS, colourPatch, coloursOf, layoutOf, layoutPatch, themePatch } from './widgetColours'
import s from './Board.module.css'

const RANGE_OPTIONS = RANGES.map(([value, label]) => ({ value, label }))
const SIDE_OPTIONS = SIDES.map(([value, label]) => ({ value, label }))
const FOLLOW = 'follow'
export const EXAMPLE_NOTE = 'Example numbers until you log trades'
export const FOLLOW_LABEL = 'Follow the board'

async function vocabulary(url) {
  const got = await getJson(url)
  return got.ok && Array.isArray(got.data.values) ? got.data.values.filter(v => typeof v === 'string') : []
}

// A floating panel: Escape closes it and focus goes back to whatever opened it.
function Panel({ title, onClose, children, foot, testId, opener, wide = false, rail = null }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.querySelector('input, button')?.focus()
    return () => { if (opener?.isConnected) opener.focus() }
  }, [opener])
  return (
    <div ref={ref} className={`${s.panel}${wide ? ` ${s.panelWide}` : ''}${rail ? ` ${s.panelRail}` : ''}`} role="dialog" aria-label={title} data-testid={testId}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className={s.panelHead}>
        <h2 className={s.panelTitle}>{title}</h2>
        <button type="button" className={s.wBtn} style={{ opacity: 1 }} aria-label="Close" onClick={onClose}>×</button>
      </div>
      {rail ? <div className={s.panelSplit}>{rail}<div className={s.panelBody}>{children}</div></div> : <div className={s.panelBody}>{children}</div>}
      {foot && <div className={s.panelFoot}>{foot}</div>}
    </div>
  )
}

function Tick({ checked, onChange, name, hint }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className={s.row} onClick={() => onChange(!checked)}>
      <span className={s.tick} aria-hidden="true">✓</span>
      <span className={s.rowText}><span className={s.rowName}>{name}</span>{hint && <span className={s.rowHint}>{hint}</span>}</span>
    </button>
  )
}

function ListFilter({ list, chosen, onToggle, onClose, opener }) {
  const { data, isLoading } = useSWR(`${DEFS_URL}/vocabulary?field=${list.field}`, vocabulary, { revalidateOnFocus: false })
  // A value chosen earlier and since gone from the member's own list can still be unticked.
  const values = useMemo(() => [...new Set([...(data || []), ...chosen])], [data, chosen])
  return (
    <Panel title={list.label} onClose={onClose} opener={opener} testId="list-filter"
      foot={<><span className={s.rowCount}>{chosen.length ? `${chosen.length} chosen` : list.all}</span><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      {isLoading && <p className={s.wNote} role="status">Loading</p>}
      {!isLoading && !values.length && <p className={s.wNote}>{`You have not used a ${list.label.toLowerCase()} on a trade yet.`}</p>}
      {values.length > 0 && <div className={s.card}>{values.map(v => <Tick key={v} name={v} checked={chosen.includes(v)} onChange={() => onToggle(v)} />)}</div>}
    </Panel>
  )
}

const optionsOf = list => list.map(([value, label]) => ({ value, label }))
const BOARD_FOR = Object.freeze([['any', 'Any time'], ...SESSION_NAMES])
function Choice({ name, hint, value, options, onChange }) {
  return (
    <div className={s.row} data-choice={name}>
      <span className={s.rowText}><span className={s.rowName}>{name}</span>{hint && <span className={s.rowHint}>{hint}</span>}</span>
      <ChoiceMenu ariaLabel={name} value={value} options={optionsOf(options)} onChange={onChange} />
    </div>
  )
}
// One colour of a widget: its swatch (the Charts colour picker), and "Board" to go back to following the board.
function ColourRow({ name, hint, value, fallback, onChange }) {
  return (
    <div className={s.row} data-colour={name}>
      <span className={s.rowText}><span className={s.rowName}>{name}</span><span className={s.rowHint}>{value ? hint : 'Follows the board.'}</span></span>
      <span className={s.colourCtl}>
        {value && <button type="button" className={s.quiet} aria-label={`${name}: follow the board`} onClick={() => onChange(null)}>Board</button>}
        <ColorPicker value={value || fallback} title={`${name}: ${value || 'follows the board'}`} onChange={onChange} />
      </span>
    </div>
  )
}
const FOLLOW_BOARD = '__board'
// A widget's own colours and layout (widgetColours.js), the Charts widget settings page's Colors and Layout: a UCT
// theme for this widget alone, its card, text and up and down colours, and every board look setting it may override.
function OwnLook({ widget, api }) {
  const [gallery, setGallery] = useState(false)
  const c = coloursOf(widget.opts)
  const layout = layoutOf(widget.opts)
  const set = patch => api.setWidget(widget.id, { opts: patch })
  const theme = c.theme ? CHART_THEME_BY_ID[c.theme] : null
  return (
    <>
      <p className={s.group}>Colours</p>
      <div className={s.card} data-testid="widget-colours">
        <div className={s.row}>
          <span className={s.rowText}><span className={s.rowName}>UCT theme</span>
            <span className={s.rowHint}>{theme ? `This widget wears ${theme.name}.` : 'One of the Charts themes, for this widget alone.'}</span></span>
          <button type="button" className={s.quiet} onClick={() => setGallery(true)}>{theme ? 'Change' : 'Pick a theme'}</button>
        </div>
        <ColourRow name="Card colour" hint="This widget's own background." value={c.bg} fallback="#1a1b1f" onChange={v => set({ ...colourPatch('bg', v), ...(v ? {} : { 'c.bg2': undefined }) })} />
        {c.bg && <ColourRow name="Fade to" hint="The card runs from its colour at the top to this one." value={c.bg2} fallback={c.bg} onChange={v => set(colourPatch('bg2', v))} />}
        <ColourRow name="Text" hint="Its name, figures and labels." value={c.ink} fallback="#ededed" onChange={v => set(colourPatch('ink', v))} />
        <ColourRow name="Up" hint="Gains: figures, bars and lines above zero." value={c.up} fallback="#3cb371" onChange={v => set(colourPatch('up', v))} />
        <ColourRow name="Down" hint="Losses. A loss is also hatched or points down, never colour alone." value={c.down} fallback="#e5534b" onChange={v => set(colourPatch('down', v))} />
      </div>
      <p className={s.group}>Layout</p>
      <div className={s.card} data-testid="widget-layout">
        {LAYOUT_SETTINGS.map(st => (
          <Choice key={st.id} name={st.label} hint={st.hint} value={layout[st.id] || FOLLOW_BOARD}
            options={[[FOLLOW_BOARD, 'Follow the board'], ...st.options]}
            onChange={v => set(layoutPatch(st.id, v === FOLLOW_BOARD ? null : v))} />
        ))}
      </div>
      <ChartThemesModal open={gallery} variant="widget" onClose={() => setGallery(false)} onApply={t => set(themePatch(t))} />
    </>
  )
}

// The Journal settings window. Each row writes one key of the boards' settings bag (workspaceSettings.js);
// the page reads them back through lookOf, so a row and what it changes cannot disagree.
// The board's look is the Charts board's own settings page (charts/density/BoardPage: Colors, the ready looks, your saved
// looks, Customize setting by setting), fed through its two contexts with the Journal's look (journalLook.js).
// A UCT theme here colours every Journal widget; the page's "Match my chart" needs a chart, so it is not offered.
const NO_CHART_WORKSPACE = Object.freeze({ applyThemeToAllWidgets: () => {} })
function JournalSettings({ settings, api, onClose, opener, journalLook }) {
  const look = lookOf(settings)
  const set = (key, value) => api.setSetting(...stored(key, value))
  return (
    <Panel title="Journal settings" onClose={onClose} opener={opener} testId="journal-settings" wide
      foot={<><button type="button" className={s.quiet} disabled={!isCustom(settings)} onClick={() => LOOK_KEYS.forEach(k => api.setSetting(k, undefined))}>Restore UCT defaults</button><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      <p className={s.group}>Style</p>
      <div className={s.card}>
        <Choice name="Look comes from" hint={look.lookFrom === 'own' ? 'Changes here change the Journal only.' : 'One look for both: a change here changes your Charts board too.'}
          value={look.lookFrom} options={LOOK_FROM_OPTIONS} onChange={v => set('lookFrom', v)} />
        <Choice name="Up and down colours" hint="Used on charts. A loss is also hatched or points down, never colour alone." value={look.palette} options={PALETTES} onChange={v => set('palette', v)} />
      </div>
      {journalLook && (
        <div className={s.lookPage} data-testid="journal-look-page">
          <WorkspaceContext.Provider value={NO_CHART_WORKSPACE}>
            <WidgetLookContext.Provider value={journalLook}>
              <BoardPage ms={ms} />
            </WidgetLookContext.Provider>
          </WorkspaceContext.Provider>
        </div>
      )}
      <p className={s.group}>Boards</p>
      <div className={s.card}>
        <Choice name="Open the Journal on" hint="For the time of day, set which board is for which part of the day under Boards." value={look.openOn} options={OPEN_ON} onChange={v => set('openOn', v)} />
      </div>
      <p className={s.group}>Widgets</p>
      <div className={s.card}>
        <Tick name="Click a number to open its trades" hint="On every widget. A widget can still turn it off for itself." checked={look.drill} onChange={on => set('drill', on)} />
      </div>
    </Panel>
  )
}

// Ask in your own words. The server turns the question into ONE widget and answers its name and the
// sentence describing it; nothing is saved or placed until "Add to this board". Every refusal is the
// server's own sentence (Compass off, today's limit, a question that is no widget).
// What the numbers under an answer are: the member's own, or (with too few closed trades yet) the engine's examples.
export const ASK_OWN = 'The numbers are worked out from your own trades.'
export const ASK_SAMPLE = 'These are example numbers. Yours replace them once you have enough closed trades.'
export const ASK_FAILED = 'The question could not be answered right now. Try again in a moment.'
export const ASK_SAVE_FAILED = 'The widget could not be saved. Try again in a moment.'
function AskBar({ board, api, full, onAdded }) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState(null)        // { plan, name, summary, key }
  const [said, setSaid] = useState('')
  const ask = async (e) => {
    e.preventDefault()
    const question = q.trim()
    if (!question || busy) return
    setBusy(true); setAnswer(null); setSaid('Working on it')
    const got = await postJson('/ask', { question })
    setBusy(false)
    if (!got.ok || !got.data.plan) { setSaid(got.message || ASK_FAILED); return }
    setSaid('')
    setAnswer({ plan: got.data.plan, name: String(got.data.name || 'My widget'), key: newIdempotencyKey(),
      summary: typeof got.data.payload?.summary === 'string' ? got.data.payload.summary : '', sample: got.data.payload?.sample === true })
  }
  const add = async () => {
    if (!answer || busy) return
    if (full) { setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`); return }
    setBusy(true)
    const got = await postJson('', { name: answer.name, plan: answer.plan }, { idempotencyKey: answer.key })
    setBusy(false)
    if (!got.ok || typeof got.data.id !== 'string') { setSaid(got.message || ASK_SAVE_FAILED); return }
    const title = answer.name.slice(0, 60)
    if (api.addWidget(SAVED_TYPE, { title, opts: { defId: got.data.id } })) {
      setAnswer(null); setQ(''); setSaid(''); onAdded(`${title} added to ${board.name}.`)
    } else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  return (
    <div data-testid="ask-bar">
      <p className={s.group}>Ask in your own words</p>
      <form className={s.ask} onSubmit={ask}>
        <input className={s.input} type="text" value={q} maxLength={300} placeholder="Win rate by setup this year"
          aria-label="Ask in your own words" onChange={e => setQ(e.target.value)} />
        <button type="submit" className={s.btn} disabled={busy || !q.trim()}>Ask</button>
      </form>
      <p className={s.said} role="status" aria-live="polite">{said}</p>
      {answer && (
        <div className={s.card} data-testid="ask-answer">
          <div className={s.row} style={{ cursor: 'default' }}>
            <span className={s.rowText}><span className={s.rowName}>{answer.name}</span>
              <span className={s.rowHint}>{answer.summary || 'A widget made from your question.'} {answer.sample ? ASK_SAMPLE : ASK_OWN}</span></span>
          </div>
          <div className={s.askFoot}>
            <button type="button" className={s.quiet} onClick={() => setAnswer(null)}>Not this</button>
            <button type="button" className={s.btn} disabled={busy} onClick={add}>Add to this board</button>
          </div>
        </div>
      )}
    </div>
  )
}

// "Build your own": the widget builder, opened here in place (it is loaded only when asked for). A
// widget it saves while it is open is added to the board the member is on. `ids` is what the member
// already had, so a widget they only edited is not added again.
export const BUILD_FAILED = 'The builder could not be opened. Try again in a moment.'
const BUILDER_ROOT = '[data-widget-builder-root]'
function useBuildYourOwn({ api, board, uid, navigate, onSaid }) {
  const live = useRef({ api, board, onSaid })
  live.current = { api, board, onSaid }
  const stop = useRef(null)
  useEffect(() => () => stop.current?.(), [])
  return async (returnFocus) => {
    if (stop.current) return
    let before
    try { before = new Set((await loadWidgetList()).map(d => d.id)) } catch { before = null }
    let mod
    try { mod = await import('../components/notebook/widgetBuilder/openWidgetBuilder.js') } catch { live.current.onSaid(BUILD_FAILED); return }
    const off = onWidgetsChanged(async () => {
      if (!before) return
      let now
      try { now = await loadWidgetList() } catch { return }
      for (const d of now) {
        if (before.has(d.id)) continue
        before.add(d.id)
        const { api: a, board: b, onSaid: say } = live.current
        const title = String(d.name || 'My widget').slice(0, 60)
        say(a.addWidget(SAVED_TYPE, { title, opts: { defId: d.id } })
          ? `${title} added to ${b.name}.`
          : `${title} is saved. A board holds up to ${MAX_WIDGETS} widgets, so remove one to add it.`)
      }
    })
    try {
      mod.openWidgetBuilder({ editor: null, uid, start: 'examples', returnFocus, ...(typeof navigate === 'function' ? { navigate } : {}) })
    } catch { off(); live.current.onSaid(BUILD_FAILED); return }
    // The builder sits on its own root; when that root goes, the builder has closed.
    const seen = new MutationObserver(() => { if (!document.querySelector(BUILDER_ROOT)) stop.current?.() })
    seen.observe(document.body, { childList: true })
    stop.current = () => { stop.current = null; seen.disconnect(); setTimeout(off, 1500) }   // a save answered as it closes still counts
  }
}

// `into`: the widget whose slot the next one goes into as a tab; `onGhost` shows where a widget would land.
function WidgetPicker({ board, api: boardApi, onClose, opener, onBuild, into = null, onGhost = () => {}, onShow = () => {} }) {
  // Whatever way a widget is added from here, the board shows it: a tall one used to land with its top out of sight.
  const api = { ...boardApi, addWidget: (type, extra) => {
    const id = boardApi.addWidget(type, into ? { ...(extra || {}), opts: { ...(extra?.opts || {}), dock: into.id } } : extra)
    if (typeof id === 'string') { onGhost(null); onShow(id) }
    return id
  } }
  useEffect(() => () => onGhost(null), [])   // eslint-disable-line react-hooks/exhaustive-deps
  const ghostOf = def => (into || !def ? {} : {
    onMouseEnter: () => onGhost({ w: def.w, h: def.h }), onFocus: () => onGhost({ w: def.w, h: def.h }),
    onMouseLeave: () => onGhost(null), onBlur: () => onGhost(null),
  })
  const [q, setQ] = useState('')
  const [said, setSaid] = useState('')
  const found = searchWidgets(q)
  const full = board.widgets.length >= MAX_WIDGETS
  const onBoard = type => board.widgets.filter(w => w.type === type).length
  const add = (w) => {
    if (api.addWidget(w.id)) setSaid(into ? `${w.name} added as a tab of ${widgetTitle(into)}.` : `${w.name} added to ${board.name}.`)
    else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  // The member's own widgets (built in the Notebook's widget builder), read when the picker opens.
  const [mine, setMine] = useState(null)            // null = loading, false = could not read, else the list
  useEffect(() => {
    let live = true
    const read = () => loadWidgetList().then(list => { if (live) setMine(list) }, () => { if (live) setMine(false) })
    read()
    const off = onWidgetsChanged(read)             // one built or asked for while the picker is open
    return () => { live = false; off() }
  }, [])
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const mineFound = Array.isArray(mine) ? mine.filter(d => words.every(x => `${d.name || ''} ${SAVED_GROUP}`.toLowerCase().includes(x))) : []
  const onBoardMine = id => board.widgets.filter(w => w.type === SAVED_TYPE && w.opts?.defId === id).length
  const addMine = (d) => {
    const name = String(d.name || 'My widget').slice(0, 60)
    if (api.addWidget(SAVED_TYPE, { title: name, opts: { defId: d.id } })) setSaid(`${name} added to ${board.name}.`)
    else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  return (
    <Panel title={into ? `Add a tab to ${widgetTitle(into)}` : 'Add a widget'} onClose={onClose} opener={opener} testId="widget-picker"
      foot={<><span className={s.rowCount}>{`${board.widgets.length} on this board · ${WIDGET_LIST.length} to choose from`}</span><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      <input className={`${s.input} ${s.search}`} type="search" value={q} placeholder="Find a widget or a stat" aria-label="Find a widget or a stat"
        onChange={e => setQ(e.target.value)} />
      <p className={s.said} role="status" aria-live="polite">{said}</p>
      {!words.length && <AskBar board={board} api={api} full={full} onAdded={setSaid} />}
      {!found.length && !mineFound.length && <p className={s.wNote}>No widget matches that.</p>}
      {GROUPS.map((g) => {
        const rows = found.filter(w => w.group === g)
        if (!rows.length) return null
        return (
          <div key={g}>
            <p className={s.group}>{g}</p>
            <div className={s.card}>
              {rows.map((w) => {
                const n = onBoard(w.id)
                return (
                  <button key={w.id} type="button" className={s.row} disabled={full} onClick={() => add(w)} data-widget={w.id} {...ghostOf(TYPE_SIZES[w.id])}>
                    <span className={s.rowText}><span className={s.rowName}>{w.name}</span><span className={s.rowHint}>{w.blurb}</span></span>
                    {n > 0 && <span className={s.rowCount}>{n === 1 ? 'On this board' : `${n} on this board`}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
      {(!words.length || mineFound.length > 0) && (
        <div data-testid="my-widgets">
          <p className={s.group}>{SAVED_GROUP}</p>
          {mine === null && <p className={s.wNote} role="status">Loading</p>}
          {mine === false && <p className={s.wNote}>Your own widgets could not be read. Try again in a moment.</p>}
          {!words.length && (
            <div className={s.card}>
              <button type="button" className={s.row} onClick={e => onBuild(e.currentTarget)} data-testid="build-your-own">
                <span className={s.rowText}><span className={s.rowName}>Build your own</span><span className={s.rowHint}>Pick what to count, how to split it and how it looks. It is added to this board when you save it.</span></span>
              </button>
            </div>
          )}
          {Array.isArray(mine) && !mine.length && <p className={s.wNote}>You have not built a widget yet.</p>}
          {mineFound.length > 0 && (
            <div className={s.card}>
              {mineFound.map((d) => {
                const n = onBoardMine(d.id)
                return (
                  <button key={d.id} type="button" className={s.row} disabled={full} onClick={() => addMine(d)} data-my-widget={d.id}>
                    <span className={s.rowText}><span className={s.rowName}>{d.name || 'My widget'}</span><span className={s.rowHint}>Built by you.</span></span>
                    {n > 0 && <span className={s.rowCount}>{n === 1 ? 'On this board' : `${n} on this board`}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}

// "What this shows": the widget explained from what the server answered with it. Every line is the
// engine's own (its sentence, its range, how many rows it read, what each figure means); nothing here
// is written by a model, so it cannot say anything the widget's numbers do not.
function asOfText(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const OWN_FIELD = 'Your own field.'
function meaningOf(meanings, m) {
  if (typeof m.key === 'string') return OWN_FIELD
  return meanings?.get(m.label) || meanings?.get(m.label.split(':')[0].trim()) || ''
}
function WhatThisShows({ card }) {
  const p = card?.payload
  const [meanings, setMeanings] = useState(null)
  useEffect(() => {
    let live = true
    loadCatalog().then((c) => {
      // The engine names a measure by its label (only a member's own formula field carries a key), and a property
      // measure reads "Label: property name", so the catalog is matched on the label before any colon.
      if (live) setMeanings(new Map((Array.isArray(c?.measures) ? c.measures : []).map(m => [m.label, m.meaning])))
    }, () => {})
    return () => { live = false }
  }, [])
  if (!p) return null
  const counted = (Array.isArray(p.measures) ? p.measures : []).filter(m => m && typeof m.label === 'string')
  const facts = [
    ['Range', p.rangeLabel], ['Accounts', p.scopeLabel],
    ['Read', Number.isInteger(p.count) ? `${p.count.toLocaleString()} ${p.count === 1 ? 'row' : 'rows'}` : ''],
    ['As of', typeof p.asOf === 'string' ? asOfText(p.asOf) : ''],
  ].filter(([, v]) => typeof v === 'string' && v)
  return (
    <div data-testid="what-this-shows">
      <p className={s.group}>What this shows</p>
      <div className={s.card}>
        {typeof p.summary === 'string' && p.summary && <p className={s.wNote} style={{ padding: '10px 12px', color: '#ededed' }}>{p.summary}</p>}
        {counted.map((m, i) => (
          <div key={`${m.key}-${i}`} className={s.field}>
            <span className={s.fieldText}>{m.label}<span className={s.rowHint}>{meaningOf(meanings, m)}</span></span>
          </div>
        ))}
        {facts.map(([k, v]) => (
          <div key={k} className={s.field}><span className={s.fieldText}>{k}</span><span className={s.rowCount}>{v}</span></div>
        ))}
        {p.sample === true && <p className={s.wNote} style={{ padding: '8px 12px' }}>These are example numbers. Yours replace them once you have enough closed trades.</p>}
        {typeof p.notice === 'string' && p.notice && <p className={s.wNote} style={{ padding: '8px 12px' }}>{p.notice}</p>}
      </div>
    </div>
  )
}

// The keys a member sets on a widget. One of them set (or a name of its own) marks it in the rail as changed.
const CUSTOM_KEYS = new Set([...Object.keys(RESET_LOOK), ...Object.keys(RESET_COLOURS), 'range', 'table', 'drill'])
const isCustomised = w => Boolean(w.title) || Object.keys(w.opts || {}).some(k => CUSTOM_KEYS.has(k))
// Every widget on the board, as the Charts settings window's rail lists them: a slot's tabs under it, the floating
// ones after the grid. A dot marks one that has its own settings (the in-use dot, UCT Signature 2b).
function WidgetRail({ board, current, onPick }) {
  const [q, setQ] = useState('')
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hit = w => words.every(x => `${widgetTitle(w)} ${widgetDef(w.type)?.name || ''}`.toLowerCase().includes(x))
  const rows = []
  for (const w of [...board.widgets.filter(isPlaced)].sort((a, b) => a.y - b.y || a.x - b.x)) {
    rows.push([w, 0])
    for (const t of tabsOf(board.widgets, w.id).slice(1)) rows.push([t, 1])
  }
  for (const w of board.widgets.filter(isFloating)) rows.push([w, 0, 'Floating'])
  const shown = rows.filter(([w]) => hit(w))
  return (
    <nav className={s.rail} aria-label="Widgets on this board">
      <input className={`${s.input} ${s.search}`} type="search" value={q} placeholder="Find a widget" aria-label="Find a widget on this board" onChange={e => setQ(e.target.value)} />
      <div className={s.railList}>
        {shown.map(([w, depth, note]) => (
          <button key={w.id} type="button" className={s.railRow} aria-current={w.id === current ? 'true' : undefined} data-depth={depth || undefined}
            onClick={e => onPick(w.id, e.currentTarget)}>
            <span className={s.railName}>{widgetTitle(w)}</span>
            {note && <span className={s.rowCount}>{note}</span>}
            {isCustomised(w) && <span className={s.railDot} data-in-use="" title="Has its own settings" aria-label="has its own settings" />}
          </button>
        ))}
        {!shown.length && <p className={s.wNote}>No widget matches that.</p>}
      </div>
    </nav>
  )
}
// Where the widget lives: a slot of its own, a tab in another widget's slot, floating, or its own window.
function Placement({ widget, board, api, onPop, popped }) {
  const others = board.widgets.filter(w => isPlaced(w) && w.id !== widget.id && w.id !== widget.opts?.dock)
  const name = widgetTitle(widget)
  return (
    <>
      <p className={s.group}>Place</p>
      <div className={s.card} data-testid="widget-place">
        {others.length > 0 && (
          <div className={s.row}>
            <span className={s.rowText}><span className={s.rowName}>Put in a tab of</span><span className={s.rowHint}>Share another widget's place on the board.</span></span>
            <ChoiceMenu ariaLabel="Put in a tab of" value="" options={[{ value: '', label: 'Choose a widget' }, ...others.map(w => ({ value: w.id, label: widgetTitle(w) }))]}
              onChange={v => { if (v) api.dockWidget(widget.id, v) }} />
          </div>
        )}
        {isDocked(widget) && <button type="button" className={s.row} onClick={() => api.undockWidget(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Take it out of its tabs</span><span className={s.rowHint}>Back onto the board in a place of its own.</span></span></button>}
        {!isFloating(widget) && <button type="button" className={s.row} onClick={() => api.floatWidget(widget.id, {})}>
          <span className={s.rowText}><span className={s.rowName}>Float over the board</span><span className={s.rowHint}>Drag it by its bar; size it from its corner.</span></span></button>}
        {isFloating(widget) && <button type="button" className={s.row} onClick={() => api.dropFloat(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Put it back on the board</span></span></button>}
        {onPop && <button type="button" className={s.row} disabled={popped} onClick={() => onPop(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Open in its own window</span><span className={s.rowHint}>{popped ? `${name} is open in its own window.` : 'For a second screen. It closes with this page.'}</span></span></button>}
      </div>
    </>
  )
}

function WidgetSettings({ widget, card, api, onClose, opener, board, onPick, onShow, onPop, popped = false, phone = false }) {
  const def = widgetDef(widget.type)
  const [title, setTitle] = useState(widget.title || '')
  const name = widgetTitle(widget)
  const saveTitle = () => api.setWidget(widget.id, { title: title.trim() === def.name ? '' : title })
  const canTable = def.saved === true || (Boolean(def.plan?.view?.type) && def.plan.view.type !== 'table')
  // What this widget is drawn as decides which fine settings it has (widgetLook.js): the view the server answered
  // with, or the one its plan names while that is still loading; a piece of the Journal has the frame's only.
  const kind = kindOf({ part: Boolean(def.part), table: widget.opts?.table === true, view: card?.payload?.view || def.plan?.view?.type, look: def.look })
  const fine = lookOfWidget(kind, widget.opts)
  const setLook = (key, value) => api.setWidget(widget.id, { opts: { [key]: storedLook(key, value) } })
  return (
    <Panel title={name} onClose={onClose} opener={opener} testId="widget-settings"
      rail={board && !phone ? <WidgetRail board={board} current={widget.id} onPick={onPick} /> : null}
      foot={<>
        <button type="button" className={s.quiet} onClick={() => { setTitle(''); api.setWidget(widget.id, { title: '', opts: { range: undefined, table: undefined, drill: undefined, ...RESET_LOOK, ...RESET_COLOURS } }) }}>Reset</button>
        <span>
          <button type="button" className={s.quiet} onClick={() => api.duplicateWidget(widget.id)}>Duplicate</button>
          <button type="button" className={s.quiet} onClick={() => { api.removeWidget(widget.id); onClose() }}>Remove</button>
          <button type="button" className={s.quiet} onClick={onClose}>Done</button>
        </span>
      </>}>
      <p className={s.wSmall} style={{ padding: '0 4px' }}>{def.blurb}</p>
      {onShow && <button type="button" className={`${s.quiet} ${s.showOn}`} onClick={() => onShow(widget.id)}>Show on board</button>}
      <WhatThisShows card={card} />
      <p className={s.group}>Name</p>
      <div className={s.card}>
        <div className={s.field}>
          <input className={s.input} style={{ width: '100%' }} value={title} maxLength={MAX_TITLE} placeholder={def.name} aria-label="Widget name"
            onChange={e => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => { if (e.key === 'Enter') saveTitle() }} />
        </div>
      </div>
      {!def.ownRange && !def.ownDates && (
        <>
          <p className={s.group}>Range</p>
          <div className={s.card}>
            <div className={s.field}>
              <span className={s.fieldText}>Date range<span className={s.rowHint}>Its own range, or follow the board.</span></span>
              <ChoiceMenu ariaLabel="Date range" value={widget.opts?.range || FOLLOW}
                options={[{ value: FOLLOW, label: FOLLOW_LABEL }, ...RANGE_OPTIONS]}
                onChange={v => api.setWidget(widget.id, { opts: { range: v === FOLLOW ? undefined : v } })} />
            </div>
          </div>
        </>
      )}
      {groupsFor(kind).map(([group, options]) => (
        <div key={group} data-look-group={group}>
          <p className={s.group}>{group}</p>
          <div className={s.card}>
            {options.map(o => (o.kind === 'tick'
              ? <Tick key={o.key} name={o.name} hint={o.hint} checked={fine[o.key]} onChange={on => setLook(o.key, on)} />
              : <Choice key={o.key} name={o.name} hint={o.hint} value={fine[o.key]} options={o.options} onChange={v => setLook(o.key, v)} />))}
          </div>
        </div>
      ))}
      <OwnLook widget={widget} api={api} />
      {board && !phone && <Placement widget={widget} board={board} api={api} onPop={onPop} popped={popped} />}
      <p className={s.group}>Behaviour</p>
      <div className={s.card}>
        {canTable && <Tick name="Show as a table" checked={widget.opts?.table === true} onChange={on => api.setWidget(widget.id, { opts: { table: on ? true : undefined } })} />}
        {!def.part && <Tick name="Click a number to open its trades" checked={widget.opts?.drill !== false} onChange={on => api.setWidget(widget.id, { opts: { drill: on ? undefined : false } })} />}
        {def.part && <p className={s.wNote} style={{ padding: '8px 12px' }}>{def.ownDates ? 'It follows the board\'s filters and turns its own months.' : def.openNow ? 'It shows what is open now, narrowed by the board\'s side, setup and symbol.' : def.follows ? 'It follows the board\'s range and filters.' : def.market ? 'It reads the market, not your trades.' : 'It always shows everything: the board\'s filters do not change it.'}</p>}
      </div>
    </Panel>
  )
}

// A board tab's right-click menu (the Charts layout dock's): rename, duplicate, move, delete. Undo brings back a delete.
function TabMenu({ menu, boards, api, onRename, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus()
    const away = (e) => { if (!ref.current?.contains(e.target)) onClose() }
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [onClose])
  const at = boards.boards.findIndex(b => b.id === menu.id)
  const full = boards.boards.length >= MAX_BOARDS
  const run = fn => () => { fn(); onClose() }
  const items = [
    ['Rename', false, () => onRename(menu.id)],
    ['Duplicate', full, () => api.duplicateBoard(menu.id)],
    ['Move left', at <= 0, () => api.moveBoard(menu.id, at - 1)],
    ['Move right', at >= boards.boards.length - 1, () => api.moveBoard(menu.id, at + 1)],
    ['Delete', boards.boards.length <= 1, () => api.deleteBoard(menu.id)],
  ]
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const live = [...ref.current.querySelectorAll('[role="menuitem"]:not([disabled])')]
    const i = live.indexOf(document.activeElement)
    live[(i + (e.key === 'ArrowDown' ? 1 : -1) + live.length) % live.length]?.focus()
  }
  return (
    <div ref={ref} className={s.tabMenu} role="menu" aria-label={`${boards.boards[at]?.name || 'Board'} board`} style={{ left: menu.x, top: menu.y }} onKeyDown={onKey}
      data-testid="board-tab-menu">
      {items.map(([name, off, fn]) => <button key={name} type="button" role="menuitem" className={s.tabMenuItem} disabled={off} onClick={run(fn)}>{name}</button>)}
    </div>
  )
}

function BoardsPanel({ boards, api, onClose, opener }) {
  const board = boards.board
  const [name, setName] = useState(board.name)
  const [fresh, setFresh] = useState('')
  const full = boards.boards.length >= MAX_BOARDS
  const at = boards.boards.findIndex(b => b.id === board.id)
  return (
    <Panel title="Boards" onClose={onClose} opener={opener} testId="boards-panel"
      foot={<><span className={s.rowCount}>{`${boards.boards.length} of ${MAX_BOARDS} boards`}</span><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      <p className={s.group}>This board</p>
      <div className={s.card}>
        <div className={s.field}>
          <input className={s.input} style={{ width: '100%' }} value={name} maxLength={MAX_NAME} aria-label="Board name"
            onChange={e => setName(e.target.value)} onBlur={() => api.renameBoard(board.id, name)} onKeyDown={(e) => { if (e.key === 'Enter') api.renameBoard(board.id, name) }} />
        </div>
        <Choice name="This board is for" hint="One board for each part of the trading day. The Journal can open on it." value={board.session || 'any'} options={BOARD_FOR}
          onChange={v => api.setBoardSession(board.id, v === 'any' ? null : v)} />
        <button type="button" className={s.row} disabled={at <= 0} onClick={() => api.moveBoard(board.id, at - 1)}><span className={s.rowName}>Move left</span></button>
        <button type="button" className={s.row} disabled={at >= boards.boards.length - 1} onClick={() => api.moveBoard(board.id, at + 1)}><span className={s.rowName}>Move right</span></button>
        <button type="button" className={s.row} disabled={full} onClick={() => api.duplicateBoard(board.id)}><span className={s.rowName}>Duplicate</span></button>
        {board.preset && <button type="button" className={s.row} disabled={!board.changed} onClick={() => api.resetBoard(board.id)}>
          <span className={s.rowText}><span className={s.rowName}>Reset to the preset</span><span className={s.rowHint}>Undo brings your version back.</span></span></button>}
        <button type="button" className={s.row} disabled={boards.boards.length <= 1} onClick={() => { api.deleteBoard(board.id); onClose() }}>
          <span className={s.rowText}><span className={s.rowName}>Delete this board</span><span className={s.rowHint}>Undo brings it back.</span></span></button>
      </div>
      <p className={s.group}>New board</p>
      <div className={s.card}>
        <div className={s.field}>
          <input className={s.input} style={{ flex: 1 }} value={fresh} maxLength={MAX_NAME} placeholder="Name a blank board" aria-label="New board name"
            onChange={e => setFresh(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && api.addBoard(fresh)) { setFresh(''); onClose() } }} />
          <button type="button" className={s.btn} disabled={full || !fresh.trim()} onClick={() => { if (api.addBoard(fresh)) { setFresh(''); onClose() } }}>Add</button>
        </div>
      </div>
      <p className={s.group}>Start from a preset</p>
      <div className={s.card}>
        {PRESETS.map(p => (
          <button key={p.id} type="button" className={s.row} disabled={full} data-preset={p.id} onClick={() => { if (api.addPresetBoard(p)) onClose() }}>
            <span className={s.rowText}><span className={s.rowName}>{p.name}</span><span className={s.rowHint}>{p.blurb}</span></span>
            <span className={s.rowCount}>{`${p.widgets.length} widgets`}</span>
          </button>
        ))}
      </div>
    </Panel>
  )
}

export default function JournalWorkspace() {
  const phone = useIsPhone()
  const tablet = useIsTablet()
  const [boards, api] = useJournalBoards(true, tablet ? 'tablet' : null)
  const { accountId } = useJ2SelectedAccount()
  const [open, setOpen] = useState(null)          // { kind: 'picker' | 'boards' | 'widget' | 'list', id?, opener, into? }
  // Widgets open in their own window (this visit only: a window closes with the page), where a new one would land,
  // and the widget the settings window just showed on the board.
  const [popped, setPopped] = useState(() => new Set())
  const [ghost, setGhost] = useState(null)
  const [focusId, setFocusId] = useState(null)
  // A widget open in its own window is saved as such (`pop`), so a reload can offer it back. The window closing
  // with the page does not count as the member closing it (PopoutWindow), so only their own close clears it.
  const drop = (id) => {
    setPopped((p) => { const n = new Set(p); n.delete(id); return n })
    setDeclined(d => new Set(d).add(id))
  }
  const pop = (id) => {
    setPopped(p => new Set(p).add(id))
    setDeclined((d) => { const n = new Set(d); n.delete(id); return n })
    api.setWidget(id, { opts: { pop: true } })
  }
  const unpop = (id) => { drop(id); api.setWidget(id, { opts: { pop: undefined } }) }
  const showOnBoard = (id) => {
    setFocusId(id)
    requestAnimationFrame(() => {
      const el = boardRef.current?.querySelector('[data-focused]')
      const r = el?.getBoundingClientRect()
      // Its top first: a widget taller than the room left is shown from its title down, never from its end.
      if (r && (r.top < 0 || r.bottom > window.innerHeight)) el.scrollIntoView({ block: r.top < 0 || r.height > window.innerHeight * 0.7 ? 'start' : 'nearest', behavior: 'smooth' })
    })
    setTimeout(() => setFocusId(f => (f === id ? null : f)), 1600)
  }
  const view = useMemo(() => viewOf(boards.settings, accountId), [boards.settings, accountId])
  const board = boards.board
  // The desktop app may open windows without a click: there, what was saved as open opens again (unless its window
  // could not be opened this visit). A browser needs the member's click, so it shows the offer instead.
  const desktop = !phone && !tablet && isDesktopApp()
  const [declined, setDeclined] = useState(() => new Set())
  const openWindows = useMemo(() => {
    if (!desktop) return popped
    const n = new Set(popped)
    for (const w of board.widgets) if (w.opts?.pop === true && !declined.has(w.id)) n.add(w.id)
    return n
  }, [desktop, popped, declined, board.widgets])
  const data = useBoardData(board.widgets, view)
  // Example numbers stand in until the member has enough trades: said once, on the board's bar, not on every card.
  const sample = Object.values(data.cards || {}).some(c => c?.payload?.sample === true)
  const [symbol, setSymbol] = useState(boards.settings.symbol || '')
  // The symbol can also be cleared from a widget ("Clear filters" in an empty trade log): the box says what is set.
  const [symbolSeen, setSymbolSeen] = useState(boards.settings.symbol || '')
  if ((boards.settings.symbol || '') !== symbolSeen) { setSymbolSeen(boards.settings.symbol || ''); setSymbol(boards.settings.symbol || '') }
  const close = () => setOpen(null)
  const show = (kind, e, id) => setOpen(o => (o && o.kind === kind && o.id === id ? null : { kind, id, opener: e?.currentTarget || null }))
  const edit = boards.edit && !phone
  const filters = filterCount(boards.settings)
  const openWidget = open?.kind === 'widget' ? board.widgets.find(w => w.id === open.id) : null
  const openList = open?.kind === 'list' ? LISTS.find(l => l.key === open.id) : null
  const look = lookOf(boards.settings)
  const jl = useJournalLook(boards.settings)
  const boardRef = useRef(null)
  const commitSymbol = () => { const v = cleanSymbol(symbol); setSymbol(v); api.setSetting('symbol', v || undefined) }
  // The builder closes the picker's view of things, so what it added is said on the page itself.
  const [built, setBuilt] = useState('')
  const auth = useContext(AuthContext)           // read optionally: no account, no kept draft, still a builder
  const navigate = useNavigate()
  const build = useBuildYourOwn({ api, board, uid: auth?.user?.id, navigate, onSaid: setBuilt })
  // The open board's tab is always in view: a board made, duplicated or opened from the Boards window may sit
  // past the edge of the strip. Only the strip scrolls, never the page.
  const tabStrip = useRef(null)
  const [tabMenu, setTabMenu] = useState(null)     // { id, x, y }: a board tab's right-click menu
  const boardTabPressFor = useLongPressBinder()    // the same menu from a 500 ms hold on touch
  const [renaming, setRenaming] = useState(null)   // the board whose tab is a name field
  const [draftName, setDraftName] = useState('')
  const startRename = (id) => { setDraftName(boards.boards.find(b => b.id === id)?.name || ''); setRenaming(id) }
  const endRename = (save) => { if (save && renaming && draftName.trim()) api.renameBoard(renaming, draftName); setRenaming(null) }
  useEffect(() => {
    const strip = tabStrip.current
    const tab = strip?.querySelector('[role="tab"][aria-selected="true"]')
    if (!strip || !tab) return
    const next = stripScroll(strip.scrollLeft, strip.clientWidth, tab.offsetLeft - strip.offsetLeft, tab.offsetWidth)
    if (next !== strip.scrollLeft) strip.scrollLeft = next
  }, [board.id, boards.boards.length])

  return (
    <div ref={boardRef} className={s.page} data-testid="journal-workspace" data-jboard="" data-palette={look.palette} {...jl.attrs}
      data-themed={jl.themeStyle ? '' : undefined} style={jl.themeStyle || undefined}>
      <div className={s.top}>
        <div className={s.tabs} role="tablist" aria-label="Boards" ref={tabStrip}>
          {boards.boards.map(b => (renaming === b.id ? (
            <input key={b.id} className={`${s.input} ${s.tabName}`} value={draftName} maxLength={MAX_NAME} aria-label="Board name" autoFocus
              onChange={e => setDraftName(e.target.value)} onBlur={() => endRename(true)}
              onKeyDown={(e) => { if (e.key === 'Enter') endRename(true); if (e.key === 'Escape') { e.stopPropagation(); endRename(false) } }} />
          ) : (
            <button key={b.id} type="button" role="tab" className={s.tab} aria-selected={b.id === board.id} tabIndex={b.id === board.id ? 0 : -1}
              aria-haspopup="menu" title="Right-click for more, double-click to rename"
              onClick={() => api.pickBoard(b.id)} onDoubleClick={() => startRename(b.id)}
              {...boardTabPressFor((e) => { e.preventDefault(); setTabMenu({ id: b.id, x: e.clientX, y: e.clientY }) })}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                const i = boards.boards.findIndex(x => x.id === b.id) + (e.key === 'ArrowRight' ? 1 : -1)
                const next = boards.boards[(i + boards.boards.length) % boards.boards.length]
                // The event's target is gone by the time the frame runs: keep the tab row now.
                const row = e.currentTarget.parentElement
                e.preventDefault()
                api.pickBoard(next.id)
                requestAnimationFrame(() => row.querySelector('[aria-selected="true"]')?.focus())
              }}>{b.name}</button>
          )))}
        </div>
        <div className={s.bar} role="group" title="Every widget on this board follows these filters" aria-label="Filters for every widget on this board">
          <ChoiceMenu ariaLabel="Date range for this board" value={view.range} options={RANGE_OPTIONS} onChange={v => api.setSetting('range', v)} />
          <ChoiceMenu ariaLabel="Side" value={boards.settings.side === 'Long' || boards.settings.side === 'Short' ? boards.settings.side : 'all'} options={SIDE_OPTIONS}
            onChange={v => api.setSetting('side', v === 'all' ? undefined : v)} />
          {LISTS.map((l) => {
            const n = Array.isArray(boards.settings[l.key]) ? boards.settings[l.key].length : 0
            return <button key={l.key} type="button" className={s.btn} aria-expanded={open?.kind === 'list' && open.id === l.key} aria-pressed={n > 0}
              onClick={e => show('list', e, l.key)}>{n ? `${l.label} · ${n}` : l.label}<UIcon name="chevronDown" size={12} gold={false} /></button>
          })}
          <input className={s.input} value={symbol} placeholder="Symbol" aria-label="Symbol" maxLength={12}
            onChange={e => setSymbol(e.target.value)} onBlur={commitSymbol} onKeyDown={(e) => { if (e.key === 'Enter') commitSymbol() }} />
          {filters > 0 && <button type="button" className={s.quiet} onClick={() => { setSymbol(''); Object.entries(CLEARED).forEach(([k, v]) => api.setSetting(k, v)) }}>Clear filters</button>}
        </div>
        <span className={s.barNote} role="status" title={sample ? EXAMPLE_HINT : filters ? 'Every widget on this board follows these filters' : undefined}>
          {built ? built : data.error ? data.error.message : data.loading ? 'Loading' : sample ? EXAMPLE_NOTE : filters ? `${filters} ${filters === 1 ? 'filter' : 'filters'} on` : ''}
        </span>
        <div className={s.actions}>
          {/* The Charts board's top bar: a quiet glyph before each word (the glyphs are decoration; the words name them). */}
          <button type="button" className={s.btn} aria-expanded={open?.kind === 'boards'} onClick={e => show('boards', e)}><UIcon name="board" size={14} gold={false} />Boards</button>
          {boards.canUndo && <button type="button" className={s.btn} onClick={() => api.undo()}><UIcon name="refresh" size={14} gold={false} />Undo</button>}
          {!phone && <button type="button" className={s.btn} aria-pressed={boards.edit} onClick={() => api.setEdit(!boards.edit)}><UIcon name={boards.edit ? 'check' : 'edit'} size={14} gold={false} />{boards.edit ? 'Done' : 'Customize'}</button>}
          <button type="button" className={s.btn} aria-expanded={open?.kind === 'picker'} onClick={e => show('picker', e)}><UIcon name="plus" size={14} gold={false} />Add widget</button>
          <button type="button" className={s.btn} aria-expanded={open?.kind === 'settings'} onClick={e => show('settings', e)}><UIcon name="sliders" size={14} gold={false} />Settings</button>
          {/* The Charts board's own screenshot: copy or download the board as a picture. */}
          {!phone && <span className={s.shot}><WorkspaceShotButton getBoard={() => boardRef.current} layoutName={board.name} /></span>}
        </div>
      </div>

      <JournalBoard board={board} cards={data.cards} view={view} edit={edit} api={api} phone={phone}
        failure={data.error && !data.refreshing ? data.error.message : null} gap={jl.gap} drill={look.drill}
        onSettings={(id, el) => setOpen(o => (o?.kind === 'widget' && o.id === id ? null : { kind: 'widget', id, opener: el }))}
        ghost={open?.kind === 'picker' && !open.into ? ghost : null} popped={openWindows} onPop={phone || tablet ? null : pop} onUnpop={unpop} onBlocked={drop}
        onAddTab={(hostId, el) => setOpen({ kind: 'picker', into: hostId, opener: el })} focusId={focusId}
        pageLook={{ attrs: { 'data-palette': look.palette, ...jl.attrs }, style: jl.themeStyle }} />

      {tabMenu && <TabMenu menu={tabMenu} boards={boards} api={api} onRename={startRename} onClose={() => setTabMenu(null)} />}
      {open?.kind === 'settings' && <JournalSettings settings={boards.settings} api={api} onClose={close} opener={open.opener} journalLook={jl.look} />}
      {open?.kind === 'picker' && <WidgetPicker key={open.into || 'board'} board={board} api={api} onClose={close} opener={open.opener} onBuild={build}
        into={open.into ? board.widgets.find(w => w.id === open.into) || null : null} onGhost={setGhost} onShow={showOnBoard} />}
      {open?.kind === 'boards' && <BoardsPanel key={board.id} boards={boards} api={api} onClose={close} opener={open.opener} />}
      {openWidget && widgetDef(openWidget.type) && <WidgetSettings key={openWidget.id} widget={openWidget} card={data.cards[openWidget.id]} api={api} onClose={close} opener={open.opener}
        board={board} phone={phone} onPick={id => setOpen(o => ({ kind: 'widget', id, opener: o?.opener || null }))} onShow={showOnBoard}
        onPop={phone || tablet ? null : pop} popped={openWindows.has(openWidget.id)} />}
      {openList && <ListFilter list={openList} chosen={Array.isArray(boards.settings[openList.key]) ? boards.settings[openList.key] : []}
        onToggle={v => api.setSetting(openList.key, toggled(boards.settings[openList.key], v))} onClose={close} opener={open.opener} />}
    </div>
  )
}
