// The Journal: a workspace of boards (behind `journal_workspace_enabled`). This is the shell: the one bar
// (WorkspaceBar.jsx), the open board or page under it, the widget picker and a widget's own settings. boardModel.js
// holds the rules, useJournalBoards.js the saved state, and useBoardData.js loads a whole board in one request.
import { Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AuthContext } from '../../../context/AuthContext'
import { useIsPhone, useIsTablet } from '../../../hooks/useBreakpoint'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import lazyChunk from '../lib/lazyChunk'
import { MAX_BOARDS, MAX_NAME, MAX_TITLE, MAX_WIDGETS, isDocked, isFloating, isPlaced } from './boardModel'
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
import { isDesktopApp } from '../../../lib/desktopBridge'
import { loadCatalog, loadWidgetList, newIdempotencyKey, onWidgetsChanged, postJson } from '../lib/builtWidgets'
import { PRESETS } from './presets'
import { viewOf } from './filters'
import FilterWindow from './FilterWindow'
import { Choice, Panel, Tick } from './panelKit'
import WorkspaceBar from './WorkspaceBar'
import { JournalSettingsContext } from './settingsContext'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import useBoardAddress, { useAddress } from './useBoardAddress'
import { isNotebookBoard } from './sections'
import { NOTEBOOK_PATH } from '../lib/journalRoutes'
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

const BoardLead = lazyChunk(() => import('./BoardLead'))

const RANGE_OPTIONS = RANGES.map(([value, label]) => ({ value, label }))
const FOLLOW = 'follow'
const NONE = Object.freeze([])
export const EXAMPLE_NOTE = 'Example numbers until you log trades'
export const FOLLOW_LABEL = 'Follow the board'

const BOARD_FOR = Object.freeze([['any', 'Any time'], ...SESSION_NAMES])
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
      <p className={s.group}>Colors</p>
      <div className={s.card} data-testid="widget-colours">
        <div className={s.row}>
          <span className={s.rowText}><span className={s.rowName}>UCT theme</span>
            <span className={s.rowHint}>{theme ? `This widget wears ${theme.name}.` : 'One of the Charts themes, for this widget alone.'}</span></span>
          <button type="button" className={s.quiet} onClick={() => setGallery(true)}>{theme ? 'Change' : 'Pick a theme'}</button>
        </div>
        <ColourRow name="Card color" hint="This widget's own background." value={c.bg} fallback="#1a1b1f" onChange={v => set({ ...colourPatch('bg', v), ...(v ? {} : { 'c.bg2': undefined }) })} />
        {c.bg && <ColourRow name="Fade to" hint="The card runs from its color at the top to this one." value={c.bg2} fallback={c.bg} onChange={v => set(colourPatch('bg2', v))} />}
        <ColourRow name="Text" hint="Its name, figures and labels." value={c.ink} fallback="#ededed" onChange={v => set(colourPatch('ink', v))} />
        <ColourRow name="Up" hint="Gains: figures, bars and lines above zero." value={c.up} fallback="#3cb371" onChange={v => set(colourPatch('up', v))} />
        <ColourRow name="Down" hint="Losses. A loss is also hatched or points down, never color alone." value={c.down} fallback="#e5534b" onChange={v => set(colourPatch('down', v))} />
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
        <Choice name="Up and down colors" hint="Used on charts. A loss is also hatched or points down, never color alone." value={look.palette} options={PALETTES} onChange={v => set('palette', v)} />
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
// The widgets the presets are made of: what most members reach for. A section shows these first and keeps the rest
// behind one press, so the list is a screen long and not twelve; the search always looks through all of them.
const COMMON = new Set(PRESETS.flatMap(p => p.widgets.map(w => w.type)))
const SECTIONS_SHOWN = [...GROUPS, SAVED_GROUP]
// A section this short is shown whole.
const SHORT = 8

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
  const [section, setSection] = useState(GROUPS[0])
  const [whole, setWhole] = useState(false)          // the section's less used ones too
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
      {!words.length && (
        <div className={s.sections} role="tablist" aria-label="Kinds of widget" onKeyDown={(e) => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
          e.preventDefault()
          const all = SECTIONS_SHOWN; const to = all[(all.indexOf(section) + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]
          setSection(to); setWhole(false)
          e.currentTarget.querySelector(`[data-section="${to}"]`)?.focus()
        }}>
          {SECTIONS_SHOWN.map(g => (
            <button key={g} type="button" role="tab" className={s.section} data-section={g} aria-selected={g === section} tabIndex={g === section ? 0 : -1}
              onClick={() => { setSection(g); setWhole(false) }}>{g}</button>
          ))}
        </div>
      )}
      {!found.length && !mineFound.length && <p className={s.wNote}>No widget matches that.</p>}
      {GROUPS.map((g) => {
        if (!words.length && g !== section) return null
        const every = found.filter(w => w.group === g)
        const rows = words.length || whole || every.length <= SHORT ? every : every.filter(w => COMMON.has(w.id))
        if (!rows.length) return null
        return (
          <div key={g}>
            {words.length > 0 && <p className={s.group}>{g}</p>}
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
            {rows.length < every.length && <button type="button" className={`${s.quiet} ${s.allOf}`} onClick={() => setWhole(true)}>{`Show ${every.length - rows.length} more`}</button>}
          </div>
        )
      })}
      {(words.length ? mineFound.length > 0 : section === SAVED_GROUP) && (
        <div data-testid="my-widgets">
          {words.length > 0 && <p className={s.group}>{SAVED_GROUP}</p>}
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

function WidgetSettings({ widget, card, api, onClose, opener, board, onShow, onPop, popped = false, phone = false }) {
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
    <Panel title={name} onClose={onClose} opener={opener} testId="widget-settings" wide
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
      {!def.chart && groupsFor(kind).map(([group, options]) => (
        <div key={group} data-look-group={group}>
          <p className={s.group}>{group}</p>
          <div className={s.card}>
            {options.map(o => (o.kind === 'tick'
              ? <Tick key={o.key} name={o.name} hint={o.hint} checked={fine[o.key]} onChange={on => setLook(o.key, on)} />
              : <Choice key={o.key} name={o.name} hint={o.hint} value={fine[o.key]} options={o.options} onChange={v => setLook(o.key, v)} />))}
          </div>
        </div>
      ))}
      {!def.chart && <OwnLook widget={widget} api={api} />}
      {board && !phone && <Placement widget={widget} board={board} api={api} onPop={onPop} popped={popped} />}
      <p className={s.group}>Behaviour</p>
      <div className={s.card}>
        {canTable && <Tick name="Show as a table" checked={widget.opts?.table === true} onChange={on => api.setWidget(widget.id, { opts: { table: on ? true : undefined } })} />}
        {!def.part && <Tick name="Click a number to open its trades" checked={widget.opts?.drill !== false} onChange={on => api.setWidget(widget.id, { opts: { drill: on ? undefined : false } })} />}
        {def.chart && <Tick name="Follow the trade you click" hint="Off keeps the symbol it is on." checked={widget.opts?.pin !== true} onChange={on => api.setWidget(widget.id, { opts: { pin: on ? undefined : true } })} />}
        {def.chart && <p className={s.wNote} style={{ padding: '8px 12px' }}>Its colors, indicators and drawings are your Charts board&apos;s, from the gear on the chart.</p>}
        {def.part && !def.chart && <p className={s.wNote} style={{ padding: '8px 12px' }}>{def.ownDates ? 'It follows the board\'s filters and turns its own months.' : def.openNow ? 'It shows what is open now, narrowed by the board\'s side, setup and symbol.' : def.follows ? 'It follows the board\'s range and filters.' : def.market ? 'It reads the market, not your trades.' : 'It always shows everything: the board\'s filters do not change it.'}</p>}
      </div>
    </Panel>
  )
}

// `here`: a board is on screen (not a page), so "this board" is the one the member sees.
function BoardsPanel({ boards, api, onClose, opener, here = true }) {
  const board = boards.board
  const [name, setName] = useState(board.name)
  const [fresh, setFresh] = useState('')
  const full = boards.boards.length >= MAX_BOARDS
  const at = boards.boards.findIndex(b => b.id === board.id)
  const offered = PRESETS.filter(p => !boards.boards.some(b => b.preset === p.id))     // one they have is a tab already
  return (
    <Panel title="Boards" onClose={onClose} opener={opener} testId="boards-panel"
      foot={<><span className={s.rowCount}>{`${boards.boards.length} of ${MAX_BOARDS} boards`}</span><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      {here && <><p className={s.group}>This board</p>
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
      </div></>}
      <p className={s.group}>New board</p>
      <div className={s.card}>
        <div className={s.field}>
          <input className={s.input} style={{ flex: 1 }} value={fresh} maxLength={MAX_NAME} placeholder="Name a blank board" aria-label="New board name"
            onChange={e => setFresh(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && api.addBoard(fresh)) { setFresh(''); onClose() } }} />
          <button type="button" className={s.btn} disabled={full || !fresh.trim()} onClick={() => { if (api.addBoard(fresh)) { setFresh(''); onClose() } }}>Add</button>
        </div>
      </div>
      {offered.length > 0 && <><p className={s.group}>Start from a preset</p>
      <div className={s.card}>
        {offered.map(p => (
          <button key={p.id} type="button" className={s.row} disabled={full} data-preset={p.id} onClick={() => { if (api.addPresetBoard(p)) onClose() }}>
            <span className={s.rowText}><span className={s.rowName}>{p.name}</span><span className={s.rowHint}>{p.blurb}</span></span>
            <span className={s.rowCount}>{p.widgets.length === 1 ? '1 widget' : `${p.widgets.length} widgets`}</span>
          </button>
        ))}
      </div></>}
    </Panel>
  )
}

const NO_MENU = Object.freeze({ items: [], newAccount: () => {} })
const reads = w => { const d = widgetDef(w.type); return Boolean(d && (d.plan || d.saved || d.follows)) }
// Which of the bar's two controls anything on the board obeys: a control nothing follows is not shown.
export const usesFilters = widgets => widgets.some(reads)
export const usesDates = widgets => widgets.some(w => { const d = widgetDef(w.type); return reads(w) && !d.ownRange && !d.ownDates })

/** The Journal: one bar and one board under it. JournalLayout hands it the rest: `settings` (the account's), `page`
 *  (what the address draws when no board stands for it, and the Notebook itself) and `menu` (the bar's More). */
export default function JournalWorkspace({ settings = null, page = null, menu = NO_MENU, moreRef = null }) {
  const phone = useIsPhone()
  const tablet = useIsTablet()
  const [boards, saved] = useJournalBoards(true, tablet ? 'tablet' : null, useAddress())
  const { showsPage, section, go } = useBoardAddress(boards, saved)
  // A board just made is opened, and deleting the open one opens its neighbour, from whatever page the member is on.
  const api = useMemo(() => {
    const open = make => (...a) => { const did = make(...a); if (did) go(); return did }
    return {
      ...saved,
      addBoard: open(saved.addBoard), addPresetBoard: open(saved.addPresetBoard), duplicateBoard: open(saved.duplicateBoard),
      deleteBoard: (id) => { const here = !showsPage && saved.peek().boardId === id; const did = saved.deleteBoard(id); if (did && here) go(); return did },
    }
  }, [saved, go, showsPage])
  const { accountId } = useJ2SelectedAccount()
  const [open, setOpen] = useState(null)          // { kind: 'picker' | 'boards' | 'settings' | 'filters' | 'widget', id?, opener, into? }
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
  // The Notebook alone on its board is the Notebook's own page, edge to edge (its address is always the Notebook's).
  const alone = !showsPage && isNotebookBoard(board)
  const drawn = !showsPage && !alone
  const inNotebook = useLocation().pathname.startsWith(NOTEBOOK_PATH)      // it keeps its own look, research and setups too
  const widgets = drawn ? board.widgets : NONE
  // The desktop app may open windows without a click: there, what was saved as open opens again (unless its window
  // could not be opened this visit). A browser needs the member's click, so it shows the offer instead.
  const desktop = !phone && !tablet && isDesktopApp()
  const [declined, setDeclined] = useState(() => new Set())
  const openWindows = useMemo(() => {
    if (!desktop) return popped
    const n = new Set(popped)
    for (const w of widgets) if (w.opts?.pop === true && !declined.has(w.id)) n.add(w.id)
    return n
  }, [desktop, popped, declined, widgets])
  // A row that is clicked goes to the board's chart, when it has one that follows. On a phone the chart is off screen
  // while the list is on it, so a row keeps opening what it opens.
  const [pickStore] = useState(createPickStore)
  const follows = !phone && widgets.some(w => widgetDef(w.type)?.chart === true && w.opts?.pin !== true)
  const chartLink = useMemo(() => ({ store: pickStore, follows }), [pickStore, follows])
  const data = useBoardData(widgets, view)
  // Example numbers stand in until the member has enough trades: said once, on the board's bar, not on every card.
  const sample = Object.values(data.cards || {}).some(c => c?.payload?.sample === true)
  const close = () => setOpen(null)
  const show = (kind, e, id) => setOpen(o => (o && o.kind === kind && o.id === id ? null : { kind, id, opener: e?.currentTarget || null }))
  // A window belongs to the board it was opened on.
  const place = showsPage ? 'page' : board.id
  const [placed, setPlaced] = useState(place)
  if (placed !== place) { setPlaced(place); if (open && open.kind !== 'boards') setOpen(null) }
  // The page stays put from board to board (lib/routePageKey.js), so a board opens at its top as a page would.
  const shellRef = useRef(null)
  const shownPlace = useRef(place)
  useLayoutEffect(() => {
    if (shownPlace.current === place) return
    shownPlace.current = place
    let up = shellRef.current
    while (up) { if (up.scrollTop > 0) up.scrollTop = 0; up = up.parentElement }
  }, [place])
  // A desktop board is always movable, as a Charts board is. On a tablet the member turns moving on first.
  const edit = tablet && boards.edit
  const movable = !phone && (!tablet || edit)
  // On a wide screen an open window stands beside the board, which makes room for it: nothing is covered.
  const beside = !phone && Boolean(open)
  const openWidget = open?.kind === 'widget' ? widgets.find(w => w.id === open.id) : null
  const look = lookOf(boards.settings)
  const jl = useJournalLook(boards.settings)
  const boardRef = useRef(null)
  const logRef = useRef(null)      // opens the bar's own Log Trade form
  // The builder closes the picker's view of things, so what it added is said on the page itself.
  const [built, setBuilt] = useState('')
  const auth = useContext(AuthContext)           // read optionally: no account, no kept draft, still a builder
  const navigate = useNavigate()
  const build = useBuildYourOwn({ api, board, uid: auth?.user?.id, navigate, onSaid: setBuilt })
  const note = !drawn ? '' : built || (data.error ? data.error.message : sample ? EXAMPLE_NOTE : '')

  return (
    <div className={s.shell} ref={shellRef} data-testid="journal-workspace">
      <WorkspaceBar boards={boards} openId={showsPage ? null : board.id} api={api} onPick={go} open={open} show={show} view={view}
        filterable={usesFilters(widgets)} dated={usesDates(widgets)} note={note} noteHint={sample ? EXAMPLE_HINT : undefined}
        phone={phone} tablet={tablet} getBoard={() => boardRef.current} menu={menu} moreRef={moreRef} logRef={logRef} />
      <div className={s.stage} data-beside={beside ? '' : undefined}>
        {drawn ? (
          <div ref={boardRef} className={s.page} data-jboard="" data-palette={look.palette} {...jl.attrs}
            data-themed={jl.themeStyle ? '' : undefined} style={jl.themeStyle || undefined}>
            <div data-board-lead=""><Suspense fallback={null}><BoardLead accountId={accountId} today={board.preset === 'today'} onLogTrade={() => logRef.current?.()} /></Suspense></div>
            <JournalSettingsContext.Provider value={settings}><BoardChartContext.Provider value={chartLink}>
              <JournalBoard board={board} cards={data.cards} view={view} edit={edit} movable={movable} api={api} phone={phone} fit={!phone && !tablet}
                failure={data.error && !data.refreshing ? data.error.message : null} gap={jl.gap} drill={look.drill}
                onSettings={(id, el) => setOpen(o => (o?.kind === 'widget' && o.id === id ? null : { kind: 'widget', id, opener: el }))}
                ghost={open?.kind === 'picker' && !open.into ? ghost : null} popped={openWindows} onPop={phone || tablet ? null : pop} onUnpop={unpop} onBlocked={drop}
                onAddTab={(hostId, el) => setOpen({ kind: 'picker', into: hostId, opener: el })} focusId={focusId || openWidget?.id}
                pageLook={{ attrs: { 'data-palette': look.palette, ...jl.attrs }, style: jl.themeStyle }} />
            </BoardChartContext.Provider></JournalSettingsContext.Provider>
          </div>
        ) : <div className={s.pageHost} data-testid="journal-page" data-tone={alone || inNotebook ? undefined : ''}>{showsPage || section === 'notebook' ? page : null}</div>}
        {open?.kind === 'settings' && <JournalSettings settings={boards.settings} api={api} onClose={close} opener={open.opener} journalLook={jl.look} />}
        {open?.kind === 'filters' && <FilterWindow settings={boards.settings} api={api} onClose={close} opener={open.opener} />}
        {open?.kind === 'picker' && <WidgetPicker key={open.into || 'board'} board={board} api={api} onClose={close} opener={open.opener} onBuild={build}
          into={open.into ? board.widgets.find(w => w.id === open.into) || null : null} onGhost={setGhost} onShow={showOnBoard} />}
        {open?.kind === 'boards' && <BoardsPanel key={board.id} boards={boards} api={api} onClose={close} opener={open.opener} here={!showsPage} />}
        {openWidget && widgetDef(openWidget.type) && <WidgetSettings key={openWidget.id} widget={openWidget} card={data.cards[openWidget.id]} api={api} onClose={close} opener={open.opener}
          board={board} phone={phone} onShow={phone || tablet ? showOnBoard : null}
          onPop={phone || tablet ? null : pop} popped={openWindows.has(openWidget.id)} />}
      </div>
    </div>
  )
}
