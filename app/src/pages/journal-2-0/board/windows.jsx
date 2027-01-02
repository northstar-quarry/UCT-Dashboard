// The Journal's windows beside a board. Everything that can be changed is in ONE of them, Customize (Widgets, Boards,
// Look); the others are a widget's own settings, the filters, and the widget list opened to add a tab to one slot.
// Their own chunk (JournalWorkspace.jsx fetches it once the page is up), so opening the Journal never waits for them.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { MAX_BOARDS, MAX_NAME, MAX_TITLE, MAX_WIDGETS, isDocked, isFloating, isPlaced } from './boardModel'
import UIcon from '../../../components/ui/UIcon'
import { UPDOWN_PALETTES } from '../../../lib/displayPrefs'
import { FIGURES, figuresOf, figuresPatch } from './results'
import { GROUPS, RANGES, TYPES as TYPE_SIZES, canLeave, searchWidgets, shelfOf, widgetDef, widgetIcon, widgetTitle, withOwnDates } from './widgetRegistry'
import { kindOfType } from './families'
import { SAVED_GROUP, SAVED_TYPE } from './parts'
import { LOOK_FROM_OPTIONS, LOOK_KEYS, OPEN_ON, SESSION_NAMES, isCustom, lookOf, stored } from './workspaceSettings'
// The Charts board's look system, shared as is: its stylesheet (data-dn-* hooks), its settings page and their contexts.
import '../../charts/density/boardDensity.css'
import BoardPage from '../../charts/density/BoardPage'
import { WidgetLookContext } from '../../charts/density/WidgetSettingsSection'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import { loadCatalog, loadWidgetList, newIdempotencyKey, onWidgetsChanged, postJson } from '../lib/builtWidgets'
import { PRESETS } from './presets'
import FilterWindow from './FilterWindow'
import { THESE_ARE_EXAMPLES } from './boardWords'
import LoadFailed from '../components/LoadFailed'
import { Choice, Panel, PanelTabs, Tick } from './panelKit'
import { groupsFor, lookOf as lookOfWidget, storedLook, kindOf, RESET_LOOK } from './widgetLook'
import ColorPicker from '../../../components/chart/ColorPicker'
import ChartThemesDoor from '../../../components/chart/ChartThemesDoor'
import { CHART_THEME_BY_ID } from '../../../components/chart/chartThemes'
import { layoutSettingsFor, RESET_COLOURS, colourPatch, coloursOf, layoutOf, layoutPatch, themePatch } from './widgetColours'
import s from './Board.module.css'
import { useThemeInk } from '../../../lib/theme'

const RANGE_OPTIONS = RANGES.map(([value, label]) => ({ value, label }))
const FOLLOW = 'follow'
export const FOLLOW_LABEL = 'Follow the board'

// Where a color picker starts when the widget has no color of its own: what it is showing now.
const PICKER_START = { card: ['--set-card', '#17181b'], text: ['--set-text', '#ededed'], up: ['--set-up', '#3fbf9a'], down: ['--set-down', '#ed766b'] }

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
function OwnLook({ widget, api, kind }) {
  const [gallery, setGallery] = useState(false)
  const c = coloursOf(widget.opts)
  const layout = layoutOf(widget.opts)
  const set = patch => api.setWidget(widget.id, { opts: patch })
  const theme = c.theme ? CHART_THEME_BY_ID[c.theme] : null
  const now = useThemeInk(PICKER_START)
  return (
    <>
      <p className={s.group}>Colors</p>
      <div className={s.card} data-testid="widget-colours">
        <div className={s.row}>
          <span className={s.rowText}><span className={s.rowName}>UCT theme</span>
            <span className={s.rowHint}>{theme ? `This widget wears ${theme.name}.` : 'One of the Charts themes, for this widget alone.'}</span></span>
          <button type="button" className={s.quiet} onClick={() => setGallery(true)}>{theme ? 'Change' : 'Pick a theme'}</button>
        </div>
        <ColourRow name="Card color" hint="This widget's own background." value={c.bg} fallback={now.card} onChange={v => set({ ...colourPatch('bg', v), ...(v ? {} : { 'c.bg2': undefined }) })} />
        {c.bg && <ColourRow name="Fade to" hint="The card runs from its color at the top to this one." value={c.bg2} fallback={c.bg} onChange={v => set(colourPatch('bg2', v))} />}
        <ColourRow name="Text" hint="Its name, figures and labels." value={c.ink} fallback={now.text} onChange={v => set(colourPatch('ink', v))} />
        <ColourRow name="Up" hint="Gains: figures, bars and lines above zero." value={c.up} fallback={now.up} onChange={v => set(colourPatch('up', v))} />
        <ColourRow name="Down" hint="Losses. A loss also has a minus or points down, never color alone." value={c.down} fallback={now.down} onChange={v => set(colourPatch('down', v))} />
      </div>
      <p className={s.group}>Layout</p>
      <div className={s.card} data-testid="widget-layout">
        {layoutSettingsFor({ kind, part: widgetDef(widget.type)?.part }).map(st => (
          <Choice key={st.id} name={st.label} hint={st.hint} value={layout[st.id] || FOLLOW_BOARD}
            options={[[FOLLOW_BOARD, 'Follow the board'], ...st.options]}
            onChange={v => set(layoutPatch(st.id, v === FOLLOW_BOARD ? null : v))} />
        ))}
      </div>
      <ChartThemesDoor menus="theme" open={gallery} variant="widget" onClose={() => setGallery(false)} onApply={t => set(themePatch(t))} />
    </>
  )
}

// Customize, Look. Each row writes one key of the boards' settings bag (workspaceSettings.js); the page reads them back
// through lookOf, so a row and what it changes cannot disagree.
// The board's look is the Charts board's own settings page (charts/density/BoardPage: Colors, the ready looks, your saved
// looks, Customize setting by setting), fed through its two contexts with the Journal's look (journalLook.js).
// A UCT theme here colours every Journal widget; the page's "Match my chart" needs a chart, so it is not offered.
const NO_CHART_WORKSPACE = Object.freeze({ applyThemeToAllWidgets: () => {} })
// Settings of the Charts board that reach nothing on a Journal card: the small icon and the second row of a widget's header, the
// search row, the column names and the company logos of the Charts lists.
const NOT_HERE = Object.freeze(['headerIcon', 'subrow', 'search', 'colhead', 'logos'])
const LOOK_DRESS = Object.freeze({ card: s.card, field: s.row, fieldLabel: s.rowName, section: s.lookGroup, sectionLabel: s.group, looksLabel: s.looksLabel })
const LOOK_WORDS = Object.freeze({
  colors: 'Widget theme', own: 'Same as the app', ownHint: 'Every widget wears the app theme, unless you gave it colors of its own.',
  themeHint: 'Every widget wears this theme, unless you gave it colors of its own.',
  looks: 'Size and style', looksHint: 'for every widget', more: 'Setting by setting', moreHint: 'build your own',
  groups: { headers: 'Headers and footers' },
  hints: { header: 'The row with the widget’s name', footer: 'The last line of the market widgets', rows: 'Rows in the trade log and other lists', numbers: 'Digits of equal width, in columns' },
  foot: 'Applies to every widget in the Journal, on every device.',
})
export const PAIR_NAME = 'Up and down colors'
function LookTab({ settings, api, journalLook, pair, onPair }) {
  const look = lookOf(settings)
  const own = look.lookFrom === 'own'
  const set = (key, value) => api.setSetting(...stored(key, value))
  // What stands on this tab goes back to what a new member has. A look of the Charts board is that board's: it is not changed from here.
  const restore = () => {
    if (own) journalLook?.restoreLook()
    LOOK_KEYS.forEach(k => api.setSetting(k, undefined))
  }
  return (
    <div className={s.tabBody} data-testid="journal-settings">
      <p className={s.group}>Colors</p>
      <div className={s.card}>
        <Link className={s.row} to="/settings?section=appearance">
          <span className={s.rowText}><span className={s.rowName}>App theme</span><span className={s.rowHint}>The Journal wears the theme you pick for the whole app.</span></span>
          <UIcon name="chevronRight" size={14} gold={false} />
        </Link>
        <Choice name={PAIR_NAME} hint="Gains and losses, everywhere in the app." value={pair}
          options={UPDOWN_PALETTES.map(p => [p.id, p.label])} onChange={onPair} />
      </div>
      <p className={s.group}>Widgets</p>
      <div className={s.card}>
        <Choice name="Look comes from" hint={own ? 'Changes here change the Journal only.' : 'A change here changes your Charts board too.'}
          value={look.lookFrom} options={LOOK_FROM_OPTIONS} onChange={v => set('lookFrom', v)} />
        <Tick name="Click a number to open its trades" hint="On most figures that count your trades. A widget can still turn it off for itself." checked={look.drill} onChange={on => set('drill', on)} />
      </div>
      {journalLook && (
        <div className={s.lookPage} data-testid="journal-look-page">
          <WorkspaceContext.Provider value={NO_CHART_WORKSPACE}>
            <WidgetLookContext.Provider value={journalLook}>
              <BoardPage ms={LOOK_DRESS} menus="theme" skip={NOT_HERE} words={LOOK_WORDS} />
            </WidgetLookContext.Provider>
          </WorkspaceContext.Provider>
        </div>
      )}
      <div className={s.restore}>
        <button type="button" className={s.quiet} disabled={!isCustom(settings)} onClick={restore}>Restore UCT defaults</button>
        <span className={s.rowHint}>{own ? 'The Journal then wears the look of your Charts board again.' : 'The look of your Charts board stays as it is.'}</span>
      </div>
    </div>
  )
}

// Ask in your own words. The server turns the question into ONE widget and answers its name and the
// sentence describing it; nothing is saved or placed until "Add to this board". Every refusal is the
// server's own sentence (Compass off, today's limit, a question that is no widget).
// What the numbers under an answer are: the member's own, or (with too few closed trades yet) the engine's examples.
export const ASK_OWN = 'The numbers are worked out from your own trades.'
export const ASK_FAILED = 'The question could not be answered right now. Try again in a moment.'
export const ASK_SAVE_FAILED = 'The widget could not be saved. Try again in a moment.'
/** `q`: what the member typed in the search box. A list they can pick from answers most searches; this makes the rest. */
function AskRow({ q, board, api, full, onAdded, enterRef }) {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState(null)        // { plan, name, summary, key }
  const [said, setSaid] = useState('')
  const question = q.trim()
  const ask = async () => {
    if (!question || busy) return
    setBusy(true); setAnswer(null); setSaid('Working on it')
    const got = await postJson('/ask', { question })
    setBusy(false)
    if (!got.ok || !got.data.plan) { setSaid(got.code === 'not_now' ? '' : got.message || ASK_FAILED); return }
    setSaid('')
    setAnswer({ plan: got.data.plan, name: String(got.data.name || 'My widget'), key: newIdempotencyKey(),
      summary: typeof got.data.payload?.summary === 'string' ? got.data.payload.summary : '', sample: got.data.payload?.sample === true })
  }
  const askRef = useRef(null)
  useEffect(() => { askRef.current = ask })
  // Enter in the search box asks, when nothing in the list matched (the box is WidgetsTab's own form).
  useEffect(() => { enterRef.current = () => askRef.current() }, [enterRef])
  const add = async () => {
    if (!answer || busy) return
    if (full) { setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`); return }
    setBusy(true)
    const got = await postJson('', { name: answer.name, plan: answer.plan }, { idempotencyKey: answer.key })
    setBusy(false)
    if (!got.ok || typeof got.data.id !== 'string') { setSaid(got.message || ASK_SAVE_FAILED); return }
    const title = answer.name.slice(0, 60)
    if (api.addWidget(SAVED_TYPE, { title, opts: { defId: got.data.id } })) {
      setAnswer(null); setSaid(''); onAdded(`${title} added to ${board.name}.`)
    } else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  return (
    <div data-testid="ask-bar">
      <div className={s.card}>
        {answer
          ? <div data-testid="ask-answer">
              <div className={s.row} style={{ cursor: 'default' }}>
                <span className={s.rowText}><span className={s.rowName}>{answer.name}</span>
                  <span className={s.rowHint}>{answer.summary || 'A widget made from your question.'} {answer.sample ? THESE_ARE_EXAMPLES : ASK_OWN}</span></span>
              </div>
              <div className={s.askFoot}>
                <button type="button" className={s.quiet} onClick={() => setAnswer(null)}>Not this</button>
                <button type="button" className={s.btn} disabled={busy} onClick={add}>Add to this board</button>
              </div>
            </div>
          : <button type="button" className={s.row} disabled={busy} onClick={ask}>
              <span className={s.rowIcon}><UIcon name="sparkle" size={15} gold={false} /></span>
              <span className={s.rowText}><span className={s.rowName}>Make it from my words</span>
                <span className={s.rowHint}>{`"${question}", worked out from your own trades.`}</span></span>
            </button>}
      </div>
      <p className={s.said} role="status" aria-live="polite">{said}</p>
    </div>
  )
}

/** The names the ready-made boards give a widget: one of them goes when the widget is turned into another of its kind. The two at the end
 *  they gave until 2026-12-31, and a board changed before that still has them. */
const GIVEN = new Set([...PRESETS.flatMap(p => p.widgets.map(w => w.title)).filter(Boolean), 'Weekday', 'Hour'])
const SECTIONS_SHOWN = [...GROUPS, SAVED_GROUP]

// The list a widget is picked from: one part at a time, a row for each kind of widget (families.js). The search looks through
// every single one.
function WidgetsTab({ board, api: boardApi, onBuild, into = null, onGhost = () => {}, onShow = () => {}, onMove = null }) {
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
  const [unfolded, setUnfolded] = useState(null)     // the kind of widget that is open (families.js)
  const askNow = useRef(null)
  const found = searchWidgets(q)
  const full = board.widgets.length >= MAX_WIDGETS
  const onBoard = type => board.widgets.filter(w => w.type === type).length
  const add = (w) => {
    if (api.addWidget(w.id)) setSaid(into ? `${w.name} added as a tab of ${widgetTitle(into)}.` : `${w.name} added to ${board.name}.`)
    else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  // The member's own widgets (built in the Notebook's widget builder), read when the picker opens.
  const [mine, setMine] = useState(null)            // null = loading, { error } = could not be read, else the list
  const readMine = useCallback(() => loadWidgetList().then(setMine, error => setMine({ error })), [])
  useEffect(() => {
    readMine()
    return onWidgetsChanged(readMine)              // one built or asked for while the picker is open
  }, [readMine])
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const mineFound = Array.isArray(mine) ? mine.filter(d => words.every(x => `${d.name || ''} ${SAVED_GROUP}`.toLowerCase().includes(x))) : []
  const onBoardMine = id => board.widgets.filter(w => w.type === SAVED_TYPE && w.opts?.defId === id).length
  const addMine = (d) => {
    const name = String(d.name || 'My widget').slice(0, 60)
    if (api.addWidget(SAVED_TYPE, { title: name, opts: { defId: d.id } })) setSaid(`${name} added to ${board.name}.`)
    else setSaid(`A board holds up to ${MAX_WIDGETS} widgets. Remove one to add another.`)
  }
  const none = words.length > 0 && !found.length && !mineFound.length
  const has = n => (n > 0 ? <span className={s.rowCount}>{n === 1 ? 'On this board' : `${n} on this board`}</span> : null)
  // One line of the list: what it is, what it shows, and whether this board has it already.
  const line = (key, icon, name, hint, n, press, extra) => (
    <button key={key} type="button" className={s.row} disabled={full} onClick={press} {...extra}>
      <span className={s.rowIcon}><UIcon name={icon} size={15} gold={false} /></span>
      <span className={s.rowText}><span className={s.rowName}>{name}</span><span className={s.rowHint}>{hint}</span></span>
      {has(n) || <span className={s.rowPlus}><UIcon name="plus" size={14} gold={false} /></span>}
    </button>
  )
  // A kind of widget: it opens under its row into the ones to pick from, one kind at a time.
  const kindRow = (k) => {
    const open = unfolded === k.id
    return (
      <div key={k.id} data-kind={k.id}>
        <button type="button" className={s.row} aria-expanded={open} onClick={() => setUnfolded(open ? null : k.id)}>
          <span className={s.rowIcon}><UIcon name={widgetIcon(widgetDef(k.of[0].type))} size={15} gold={false} /></span>
          <span className={s.rowText}><span className={s.rowName}>{k.name}</span><span className={s.rowHint}>{k.blurb}</span></span>
          {has(k.of.reduce((n, o) => n + onBoard(o.type), 0))}
          <span className={s.rowPlus}><UIcon name={open ? 'chevronUp' : 'chevronDown'} size={13} gold={false} /></span>
        </button>
        {open && (
          <div className={s.kinds} role="group" aria-label={k.name}>
            {k.of.map(o => (
              <button key={o.type} type="button" className={s.kind} disabled={full} title={widgetDef(o.type).blurb} data-widget={o.type} onClick={() => add(widgetDef(o.type))} {...ghostOf(TYPE_SIZES[o.type])}>
                <span>{o.label}</span>
                {has(onBoard(o.type)) || <span className={s.rowPlus}><UIcon name="plus" size={13} gold={false} /></span>}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className={s.tabBody} data-testid="widget-picker">
      <form onSubmit={(e) => { e.preventDefault(); if (none) askNow.current?.() }}>
        <input className={`${s.input} ${s.search}`} type="search" value={q} maxLength={300} placeholder="Find a widget, or describe one" aria-label="Find a widget, or describe one"
          onChange={e => setQ(e.target.value)} />
      </form>
      <p className={s.said} role="status" aria-live="polite">{said}</p>
      {!words.length && (
        <div className={s.sections} role="tablist" aria-label="Kinds of widget" onKeyDown={(e) => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
          e.preventDefault()
          const all = SECTIONS_SHOWN; const to = all[(all.indexOf(section) + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]
          setSection(to); setUnfolded(null)
          e.currentTarget.querySelector(`[data-section="${to}"]`)?.focus()
        }}>
          {SECTIONS_SHOWN.map(g => (
            <button key={g} type="button" role="tab" className={s.section} data-section={g} aria-selected={g === section} tabIndex={g === section ? 0 : -1}
              onClick={() => { setSection(g); setUnfolded(null) }}>{g}</button>
          ))}
        </div>
      )}
      {none && <p className={s.wNote}>No widget goes by that name.</p>}
      {(words.length ? [...new Set(found.map(w => w.group))] : [section]).map((g) => {
        const rows = words.length ? found.filter(w => w.group === g) : shelfOf(g)
        if (!rows.length) return null
        return (
          <div key={g} className={s.tabPart}>
            {words.length > 0 && <p className={s.group}>{g}</p>}
            <div className={s.card}>
              {rows.map(w => (w.of ? kindRow(w) : line(w.id, widgetIcon(w), w.name, w.blurb, onBoard(w.id), () => add(w), { 'data-widget': w.id, ...ghostOf(TYPE_SIZES[w.id]) })))}
            </div>
          </div>
        )
      })}
      {(words.length ? mineFound.length > 0 || mine?.error : section === SAVED_GROUP) && (
        <div className={s.tabPart} data-testid="my-widgets">
          {words.length > 0 && <p className={s.group}>{SAVED_GROUP}</p>}
          {mine === null && <p className={s.wNote} role="status">Loading</p>}
          <LoadFailed compact what="your own widgets" error={mine?.error} onRetry={readMine} />
          {!words.length && (
            <div className={s.card}>
              <button type="button" className={s.row} onClick={e => onBuild(e.currentTarget)} data-testid="build-your-own">
                <span className={s.rowIcon}><UIcon name="wrench" size={15} gold={false} /></span>
                <span className={s.rowText}><span className={s.rowName}>Build your own</span><span className={s.rowHint}>Pick what to count, how to split it and how it looks. It is added to this board when you save it.</span></span>
              </button>
            </div>
          )}
          {Array.isArray(mine) && !mine.length && <p className={s.wNote}>You have not built a widget yet.</p>}
          {mineFound.length > 0 && (
            <div className={s.card}>
              {mineFound.map(d => line(d.id, widgetIcon(widgetDef(SAVED_TYPE)), d.name || 'My widget', 'Built by you.', onBoardMine(d.id), () => addMine(d), { 'data-my-widget': d.id }))}
            </div>
          )}
        </div>
      )}
      {words.length > 0 && <AskRow q={q} board={board} api={api} full={full} onAdded={(t) => { setQ(''); setSaid(t) }} enterRef={askNow} />}
      {onMove && !words.length && (
        <div className={s.card}>
          <button type="button" className={s.row} onClick={onMove}>
            <span className={s.rowIcon}><UIcon name="expand" size={15} gold={false} /></span>
            <span className={s.rowText}><span className={s.rowName}>Move and resize widgets</span><span className={s.rowHint}>Drag a widget by its name. Press Done moving when it is right.</span></span>
          </button>
        </div>
      )}
    </div>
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
function WhatThisShows({ card, blurb }) {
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
  if (!p) return <p className={s.wNote} style={{ padding: '0 4px' }}>{blurb}</p>
  const counted = (Array.isArray(p.measures) ? p.measures : []).filter(m => m && typeof m.label === 'string')
  const facts = [
    ['Range', p.rangeLabel], ['Accounts', p.scopeLabel],
    ['Read', Number.isInteger(p.count) ? `${p.count.toLocaleString()} ${p.count === 1 ? 'row' : 'rows'}` : ''],
    ['As of', typeof p.asOf === 'string' ? asOfText(p.asOf) : ''],
  ].filter(([, v]) => typeof v === 'string' && v)
  return (
    <div className={s.tabPart} data-testid="what-this-shows">
      <p className={s.group}>What this shows</p>
      <div className={s.card}>
        <p className={s.wNote} style={{ padding: '10px 12px', color: 'var(--set-text)' }}>{(typeof p.summary === 'string' && p.summary) || blurb}</p>
        {counted.map((m, i) => (
          <div key={`${m.key}-${i}`} className={s.field}>
            <span className={s.fieldText}>{m.label}<span className={s.rowHint}>{meaningOf(meanings, m)}</span></span>
          </div>
        ))}
        {facts.map(([k, v]) => (
          <div key={k} className={s.field}><span className={s.fieldText}>{k}</span><span className={s.rowCount}>{v}</span></div>
        ))}
        {p.sample === true && <p className={s.wNote} style={{ padding: '8px 12px' }}>{THESE_ARE_EXAMPLES}</p>}
        {typeof p.notice === 'string' && p.notice && <p className={s.wNote} style={{ padding: '8px 12px' }}>{p.notice}</p>}
      </div>
    </div>
  )
}

// Where the widget lives: a slot of its own, a tab in another widget's slot, floating, or its own window.
function Placement({ widget, board, api, onPop, popped, onAddTab, onFloat, onArrows }) {
  const others = board.widgets.filter(w => isPlaced(w) && w.id !== widget.id && w.id !== widget.opts?.dock)
  const name = widgetTitle(widget)
  return (
    <>
      <div className={s.card} data-testid="widget-place">
        {others.length > 0 && (
          <div className={s.row}>
            <span className={s.rowText}><span className={s.rowName}>Put in a tab of</span><span className={s.rowHint}>Share another widget's place on the board.</span></span>
            <ChoiceMenu ariaLabel="Put in a tab of" value="" options={[{ value: '', label: 'Choose a widget' }, ...others.map(w => ({ value: w.id, label: widgetTitle(w) }))]}
              onChange={v => { if (v) api.dockWidget(widget.id, v) }} />
          </div>
        )}
        {onAddTab && !isFloating(widget) && <button type="button" className={s.row} onClick={onAddTab}>
          <span className={s.rowText}><span className={s.rowName}>Add a tab here</span><span className={s.rowHint}>Another widget, in this one's place.</span></span></button>}
        {isDocked(widget) && <button type="button" className={s.row} onClick={() => api.undockWidget(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Take it out of its tabs</span><span className={s.rowHint}>Back onto the board in a place of its own.</span></span></button>}
        {!isFloating(widget) && <button type="button" className={s.row} onClick={() => (onFloat ? onFloat() : api.floatWidget(widget.id, {}))}>
          <span className={s.rowText}><span className={s.rowName}>Float over the board</span><span className={s.rowHint}>Drag it by its bar; size it from its corner.</span></span></button>}
        {isFloating(widget) && <button type="button" className={s.row} onClick={() => api.dropFloat(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Put it back on the board</span></span></button>}
        {onPop && canLeave(widget.type) && <button type="button" className={s.row} disabled={popped} onClick={() => onPop(widget.id)}>
          <span className={s.rowText}><span className={s.rowName}>Open in its own window</span><span className={s.rowHint}>{popped ? `${name} is open in its own window.` : 'For a second screen. It closes with this page.'}</span></span></button>}
        {onArrows && !isFloating(widget) && <button type="button" className={s.row} onClick={onArrows}>
          <span className={s.rowText}><span className={s.rowName}>Move with the arrow keys</span><span className={s.rowHint}>Shift and an arrow key resize it.</span></span></button>}
      </div>
    </>
  )
}

// Which figures the results strip shows (results.js). The last one ticked cannot be cleared: a strip is never empty.
function StripFigures({ widget, api }) {
  const on = new Set(figuresOf(widget).map(f => f.id))
  return (
    <>
      <p className={s.group}>Figures</p>
      <div className={`${s.card} ${s.ticks}`} data-testid="strip-figures">
        {FIGURES.map(f => <Tick key={f.id} name={f.label} checked={on.has(f.id)}
          onChange={(want) => { const patch = figuresPatch(widget, f.id, want); if (patch) api.setWidget(widget.id, { opts: patch }) }} />)}
      </div>
    </>
  )
}
/** What a piece of the Journal follows, in one sentence. */
const followsOf = def => (def.chart ? 'Its colors, indicators and drawings are your Charts board\'s, from the gear on the chart.'
  : def.ownDates ? 'It follows the board\'s filters and turns its own months.' : def.openNow ? 'It shows what is open now, narrowed by the board\'s side, setup and symbol.'
    : def.follows ? 'It follows the board\'s range and filters.' : def.market ? 'It reads the market, not your trades.' : 'It always shows everything: the board\'s filters do not change it.')

export function WidgetSettings({ widget, card, api, onClose, opener, board, onPop, popped = false, phone = false, onAddTab = null, onFloat = null, onArrows = null }) {
  const def = widgetDef(widget.type)
  const [title, setTitle] = useState(widget.title || '')
  const [tab, setTab] = useState('settings')
  const name = widgetTitle(widget)
  const saveTitle = () => api.setWidget(widget.id, { title: title.trim() === def.name ? '' : title })
  const sort = kindOfType(widget.type)
  const turnInto = (type) => {
    const given = GIVEN.has(widget.title)
    if (given) setTitle('')
    api.setWidget(widget.id, { type, ...(given ? { title: '' } : {}) })
  }
  const canTable = !def.strip && (def.saved === true || (Boolean(def.plan?.view?.type) && def.plan.view.type !== 'table'))
  // What this widget is drawn as decides which fine settings it has (widgetLook.js): the view the server answered
  // with, or the one its plan names while that is still loading; a piece of the Journal has the frame's only.
  const kind = kindOf({ part: Boolean(def.part), table: widget.opts?.table === true, view: card?.payload?.view || def.plan?.view?.type, look: def.look })
  const fine = lookOfWidget(kind, widget.opts)
  const setLook = (key, value) => api.setWidget(widget.id, { opts: { [key]: storedLook(key, value) } })
  const groups = def.chart ? [] : groupsFor(kind)
  const options = ([group, list]) => (
    <div key={group} className={s.tabPart} data-look-group={group}>
      {/* The results strip lists its figures under "Figures"; how they are drawn comes after, under its own word. */}
      <p className={s.group}>{def.strip && group === 'Figures' ? 'Style' : group}</p>
      <div className={s.card}>
        {list.map(o => (o.kind === 'tick'
          ? <Tick key={o.key} name={o.name} hint={o.hint} checked={fine[o.key]} onChange={on => setLook(o.key, on)} />
          : <Choice key={o.key} name={o.name} hint={o.hint} value={fine[o.key]} options={o.options} onChange={v => setLook(o.key, v)} />))}
      </div>
    </div>
  )
  const tabs = [['settings', 'Settings'], !def.chart && ['look', 'Look'], board && !phone && ['place', 'Place']].filter(Boolean)
  const open = tabs.some(t => t[0] === tab) ? tab : 'settings'
  return (
    <Panel title={name} onClose={onClose} opener={opener} testId="widget-settings"
      tabs={tabs.length > 1 ? <PanelTabs label={`${name}: what to change`} tabs={tabs} value={open} onChange={setTab} /> : null}
      foot={<>
        <button type="button" className={s.quiet} onClick={() => { setTitle(''); api.setWidget(widget.id, { title: '', opts: { range: undefined, table: undefined, drill: undefined, figs: undefined, ...RESET_LOOK, ...RESET_COLOURS } }) }}>Reset</button>
        <span>
          <button type="button" className={s.quiet} onClick={() => api.duplicateWidget(widget.id)}>Duplicate</button>
          <button type="button" className={s.quiet} onClick={() => { api.removeWidget(widget.id); onClose() }}>Remove</button>
          <button type="button" className={s.quiet} onClick={onClose}>Done</button>
        </span>
      </>}>
      {open === 'settings' && (
        <div className={s.tabBody}>
          <div className={s.card}>
            <div className={s.field}>
              <span className={s.fieldName}>Name</span>
              <input className={s.input} style={{ flex: 1, minWidth: 0 }} value={title} maxLength={MAX_TITLE} placeholder={def.name} aria-label="Widget name"
                onChange={e => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => { if (e.key === 'Enter') saveTitle() }} />
            </div>
            {sort && (
              <div className={s.field}>
                <span className={s.fieldText}>Show<span className={s.rowHint}>{sort.name}</span></span>
                <ChoiceMenu ariaLabel="Show" value={widget.type} options={sort.of.map(o => ({ value: o.type, label: o.label }))} onChange={turnInto} />
              </div>
            )}
            {!def.ownRange && !def.ownDates && (
              <div className={s.field}>
                <span className={s.fieldText}>Date range<span className={s.rowHint}>Its own range, or follow the board.</span></span>
                <ChoiceMenu ariaLabel="Date range" value={widget.opts?.range || FOLLOW}
                  options={[{ value: FOLLOW, label: FOLLOW_LABEL }, ...RANGE_OPTIONS]}
                  onChange={v => api.setWidget(widget.id, { opts: { range: v === FOLLOW ? undefined : v } })} />
              </div>
            )}
            {canTable && <Tick name="Show as a table" checked={widget.opts?.table === true} onChange={on => api.setWidget(widget.id, { opts: { table: on ? true : undefined } })} />}
            {!def.part && <Tick name="Click a number to open its trades" checked={widget.opts?.drill !== false} onChange={on => api.setWidget(widget.id, { opts: { drill: on ? undefined : false } })} />}
            {def.chart && <Tick name="Follow the trade you click" hint="Off keeps the symbol it is on." checked={widget.opts?.pin !== true} onChange={on => api.setWidget(widget.id, { opts: { pin: on ? undefined : true } })} />}
          </div>
          {def.strip && <StripFigures widget={widget} api={api} />}
          {groups.filter(g => g[0] !== 'Frame').map(options)}
          {def.part
            ? <p className={s.wNote} style={{ padding: '0 4px' }}>{def.blurb} {followsOf(def)}</p>
            : <WhatThisShows card={card} blurb={def.blurb} />}
        </div>
      )}
      {open === 'look' && <div className={s.tabBody}>{groups.filter(g => g[0] === 'Frame').map(options)}<OwnLook widget={widget} api={api} kind={kind} /></div>}
      {open === 'place' && <div className={s.tabBody}><Placement widget={widget} board={board} api={api} onPop={onPop} popped={popped} onAddTab={onAddTab} onFloat={onFloat} onArrows={onArrows} /></div>}
    </Panel>
  )
}

// Customize, Boards. `here`: a board is on screen (not a page), so "this board" is the one the member sees. `adding`: the
// "+" beside the tabs opened it, so adding one comes first.
function BoardsTab({ boards, api, onDone, here = true, adding = false }) {
  const board = boards.board
  const [name, setName] = useState(board.name)
  const [fresh, setFresh] = useState('')
  const full = boards.boards.length >= MAX_BOARDS
  const at = boards.boards.findIndex(b => b.id === board.id)
  const offered = PRESETS.filter(p => !boards.boards.some(b => b.preset === p.id))     // one they have is a tab already
  const look = lookOf(boards.settings)
  const save = () => { if (name.trim() && name.trim() !== board.name) api.renameBoard(board.id, name) }
  const addBlank = () => { if (api.addBoard(fresh)) { setFresh(''); onDone() } }
  const mine = here && (
    <div key="mine" className={s.tabPart}>
      <p className={s.group}>This board</p>
      <div className={s.card}>
        <div className={s.field}>
          <span className={s.fieldName}>Name</span>
          <input className={s.input} style={{ flex: 1, minWidth: 0 }} value={name} maxLength={MAX_NAME} aria-label="Board name"
            onChange={e => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
        </div>
        <Choice name="This board is for" hint="The Journal can open on the board for the time of day." value={board.session || 'any'} options={BOARD_FOR}
          onChange={v => api.setBoardSession(board.id, v === 'any' ? null : v)} />
        <div className={s.acts}>
          <button type="button" className={s.quiet} disabled={at <= 0} onClick={() => api.moveBoard(board.id, at - 1)}>Move left</button>
          <button type="button" className={s.quiet} disabled={at >= boards.boards.length - 1} onClick={() => api.moveBoard(board.id, at + 1)}>Move right</button>
          <button type="button" className={s.quiet} disabled={full} onClick={() => api.duplicateBoard(board.id)}>Duplicate</button>
          {board.preset && board.changed && <button type="button" className={s.quiet} title="Undo brings your version back." onClick={() => api.resetBoard(board.id)}>Reset</button>}
          <button type="button" className={s.quiet} data-danger="" disabled={boards.boards.length <= 1} title="Undo brings it back." onClick={() => api.deleteBoard(board.id)}>Delete</button>
        </div>
      </div>
    </div>
  )
  const more = (
    <div key="more" className={s.tabPart}>
      <p className={s.group}>Add a board</p>
      <div className={s.card}>
        {offered.map(p => (
          <button key={p.id} type="button" className={s.row} disabled={full} data-preset={p.id} onClick={() => { if (api.addPresetBoard(p)) onDone() }}>
            <span className={s.rowText}><span className={s.rowName}>{p.name}</span><span className={s.rowHint}>{p.blurb}</span></span>
            <span className={s.rowPlus}><UIcon name="plus" size={14} gold={false} /></span>
          </button>
        ))}
        <div className={s.field}>
          <input className={s.input} style={{ flex: 1, minWidth: 0 }} value={fresh} maxLength={MAX_NAME} placeholder="A blank board: name it" aria-label="New board name"
            onChange={e => setFresh(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addBlank() }} />
          <button type="button" className={s.btn} disabled={full || !fresh.trim()} onClick={addBlank}>Add</button>
        </div>
      </div>
      {full && <p className={s.wNote}>{`You have ${MAX_BOARDS} boards, the most the Journal holds. Delete one to add another.`}</p>}
    </div>
  )
  return (
    <div className={s.tabBody} data-testid="boards-panel">
      {adding ? [more, mine] : [mine, more]}
      <div className={s.card}>
        <Choice name="Open the Journal on" value={look.openOn} options={OPEN_ON} onChange={v => api.setSetting(...stored('openOn', v))} />
      </div>
    </div>
  )
}

const CUSTOMIZE_TABS = Object.freeze([['picker', 'Widgets'], ['boards', 'Boards'], ['settings', 'Look']])
/** Everything about the boards that can be changed, in one window. Its open tab is the workspace's `open.kind`. */
function Customize({ open, onTab, onClose, opener, children, here }) {
  // With no board on screen there is nothing to put a widget on.
  const tabs = here ? CUSTOMIZE_TABS : CUSTOMIZE_TABS.slice(1)
  return (
    <Panel title="Customize" onClose={onClose} opener={opener} testId="customize-window"
      tabs={<PanelTabs label="What to change" tabs={tabs} value={open.kind} onChange={onTab} />}
      foot={<><span /><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
      {children}
    </Panel>
  )
}

/** The one window that is open (JournalWorkspace.jsx says which). `touch`: a phone or a tablet, where a
 *  widget never opens in a window of its own. */
export default function Windows({ open, onClose, onTab, boards, board, api, dated, card, widget, look, pair, onPair, here, phone, touch, onBuild, onGhost, onShow, onPop, popped, onMove, onAddTab, onFloat, onArrows }) {
  const at = { onClose, opener: open.opener }
  if (open.kind === 'filters') return <FilterWindow settings={boards.settings} api={api} dated={dated} apart={withOwnDates(board?.widgets || [])} atDates={open.id === 'dates'} {...at} />
  if (open.kind === 'picker' && open.into) {
    const into = board.widgets.find(w => w.id === open.into) || null
    return (
      <Panel title={into ? `Add a tab to ${widgetTitle(into)}` : 'Add a widget'} testId="customize-window" {...at}
        foot={<><span /><button type="button" className={s.quiet} onClick={onClose}>Done</button></>}>
        <WidgetsTab key={open.into} board={board} api={api} into={into} onBuild={onBuild} onShow={onShow} />
      </Panel>
    )
  }
  if (open.kind === 'widget') {
    return widget ? <WidgetSettings key={widget.id} widget={widget} card={card} board={board} phone={phone} api={api} onPop={touch ? null : onPop} popped={popped.has(widget.id)} onAddTab={onAddTab} onFloat={onFloat} onArrows={onArrows} {...at} /> : null
  }
  return (
    <Customize open={open} onTab={onTab} here={here} {...at}>
      {open.kind === 'picker' && <WidgetsTab key="board" board={board} api={api} onBuild={onBuild} onGhost={onGhost} onShow={onShow} onMove={onMove} />}
      {open.kind === 'boards' && <BoardsTab key={board.id} boards={boards} api={api} here={here} adding={open.id === 'add'} onDone={onClose} />}
      {open.kind === 'settings' && <LookTab settings={boards.settings} api={api} journalLook={look} pair={pair} onPair={onPair} />}
    </Customize>
  )
}
