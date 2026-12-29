/**
 * The Insert panel: the "/" menu for people who do not reach for "/". The same rows, in the same order and under the same
 * names (SlashMenu.jsx `menuItems`), under a search field that reads what "/" reads ("chart AMD 15m"), with a short form for
 * a row that needs a stock or a day first. What goes into the note is always the row's own command, so each thing has one
 * way in. On touch it is a sheet; elsewhere it hangs from the Insert button, inside the note's sticky bar.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import UIcon from '../../../../components/ui/UIcon'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Sheet from '../../../../components/mobile/Sheet'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import { isReconstructable } from '../../../../widgets/registry'
import { MTF_STACK_TFS, etTodayIso, parseChartSlashArgs } from '../../lib/widgetEmbedCore'
import { CAPTURE_KINDS } from '../../lib/notebookWidgets'
import { COT_SYMBOLS_URL, cotMarkets } from '../../lib/cotMarkets'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import { withInsertDoor } from '../../lib/notebookUsage'
import { SLASH_SECTIONS, SlashRows, menuItems, menuLoads, noMatchLines } from './SlashMenu'
import styles from './WidgetPalette.module.css'

export const INSERT_PANEL = 'Insert into this note'

// The timeframes in the "/" grammar's own tokens (case tells a month from a minute), so its parser stays the one validator.
const TIMES = [['1m', '1 minute'], ['5m', '5 minutes'], ['15m', '15 minutes'], ['30m', '30 minutes'], ['1h', '1 hour'],
  ['D', 'Day'], ['W', 'Week'], ['M', 'Month']].map(([value, label]) => ({ value, label }))
const AGAINST = [['SPY', 'SPY'], ['QQQ', 'QQQ'], ['sector', 'Its sector ETF'], ['theme', 'Its theme ETF']]
  .map(([value, label]) => ({ value, label }))
// What a row's form asks for beside the stock.
const FORMS = {
  chart: { time: true, day: 'Day (optional)' },
  mtf: { day: 'Day (optional)' },
  compare: { time: true, day: 'Day to compare with today' },
  vs: { time: true, day: 'Day (optional)', against: true },
}
// A row that turns the selected paragraphs into something keeps the selection; anything else goes in after it.
const TURNS = /^(Heading \d|Bullet list|Numbered list|Checklist|Quote|Code block)$/

/** Why a day cannot be drawn: it is ahead of us, or past what the timeframe still has bars for. */
function dayTrouble(cmd, sym, tf, day) {
  if (!day || !sym) return null
  if (day > etTodayIso()) return 'That day has not happened yet.'
  const args = parseChartSlashArgs(`${sym} ${tf} ${day}`)
  const tfs = cmd === 'mtf' ? MTF_STACK_TFS : [args?.tf || 'D']
  return tfs.every((t) => isReconstructable('chart', { symbol: sym, tf: t, to: day })) ? null
    : 'There are no bars that far back at that timeframe.'
}

/** After an insert the caret sits just after the new embed(s): select the embed right before it. */
function selectLastInsertedEmbed(editor) {
  try {
    const { state } = editor
    const caret = state?.selection?.from
    if (!Number.isFinite(caret)) return
    let pos = -1
    state.doc.descendants((n, p) => {
      if (n.type.name === 'widgetEmbed' && p + n.nodeSize <= caret) pos = p
      return true
    })
    if (pos >= 0) editor.chain().focus().setNodeSelection(pos).run()
  } catch { /* a stub editor (or one mid-teardown) keeps its caret */ }
}

/** Runs a row's command where the caret is. An embed left selected by a click is stepped off first: an insert over a
 *  selected node would replace it. */
function insertRow(editor, item, via) {
  editor.chain().focus().caretAfterWidgetEmbed().run()
  const to = editor.state?.selection?.to
  if (Number.isFinite(to) && !editor.state.selection.empty && !TURNS.test(item.title)) editor.commands.setTextSelection(to)
  const at = Number.isFinite(to) ? { from: to, to } : null
  withInsertDoor(via, () => item.command({ editor, range: at }))
  // Spec S3 (detail #36): a new chart takes focus, selected, so its head and its type-to-search answer at once.
  if (FORMS[item.cmd] && item.cmd !== 'vs') selectLastInsertedEmbed(editor)
}

/** The stock (or market), the timeframe and the day one row needs. */
function RowForm({ row, editor, onInsert }) {
  const ids = useId()
  const symRef = useRef(null)
  const [sym, setSym] = useState('')
  const [tf, setTf] = useState('D')
  const [day, setDay] = useState('')
  const [against, setAgainst] = useState('SPY')
  const form = FORMS[row.cmd] || {}
  const markets = useCotMarkets(CAPTURE_KINDS.find((k) => k.cmd === row.cmd)?.picker === 'cot')
  useEffect(() => { symRef.current?.focus() }, [])

  const words = [row.cmd, sym, form.against && against, form.time && tf !== 'D' && tf, form.day && day].filter(Boolean).join(' ')
  const trouble = form.day ? dayTrouble(row.cmd, sym, tf, day) : null
  const ready = sym && !trouble ? menuItems(words, editor).find((it) => it.cmd === row.cmd && !it.asks) : null
  const q = sym.toLowerCase()
  const near = markets && markets.filter((m) => m.symbol !== sym && (m.symbol.toLowerCase().startsWith(q) || m.name.toLowerCase().includes(q))).slice(0, 6)

  return (
    <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (ready) onInsert(ready) }}>
      <p className={styles.hint}>{row.description}</p>
      <label className={styles.field} htmlFor={`${ids}-sym`}>
        <span>{markets ? 'Market' : 'Ticker'}</span>
        <input id={`${ids}-sym`} ref={symRef} className={styles.input} value={sym} autoComplete="off" autoCapitalize="characters" spellCheck={false}
          placeholder={markets ? 'ES, CL or GC' : 'NVDA'}
          // One token: a space must never carry another word of the "/" grammar in with it.
          onChange={(e) => setSym(e.target.value.toUpperCase().replace(/\s+/g, ''))} />
      </label>
      {near?.length > 0 && (
        <div className={styles.near} role="group" aria-label="Markets">
          {near.map((m) => (
            <button key={m.symbol} type="button" className={styles.nearRow} onClick={() => { setSym(m.symbol); symRef.current?.focus() }}>
              <span>{m.symbol}</span><span className={styles.nearName}>{m.name}</span>
            </button>
          ))}
        </div>
      )}
      {form.against && (
        <div className={styles.field}><span>Beside</span><ChoiceMenu ariaLabel="Beside" value={against} options={AGAINST} onChange={setAgainst} /></div>
      )}
      {form.time && (
        <div className={styles.field}><span>Timeframe</span><ChoiceMenu ariaLabel="Timeframe" value={tf} options={TIMES} onChange={setTf} /></div>
      )}
      {form.day && (
        <label className={styles.field} htmlFor={`${ids}-day`}>
          <span>{form.day}</span>
          <input id={`${ids}-day`} type="date" className={styles.input} value={day} max={etTodayIso()} onChange={(e) => setDay(e.target.value)} />
        </label>
      )}
      <div className={styles.foot}>
        <span className={styles.trouble} role="status">{trouble}</span>
        <button type="submit" className={styles.main} disabled={!ready}>Insert</button>
      </div>
    </form>
  )
}

/** The COT page's own markets, read once when its form opens. A failed read leaves a plain field. */
function useCotMarkets(wanted) {
  const [markets, setMarkets] = useState(wanted ? [] : null)
  useEffect(() => {
    if (!wanted) return undefined
    let alive = true
    fetch(COT_SYMBOLS_URL, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (alive && body) setMarkets(cotMarkets(body)) })
      .catch(() => {})
    return () => { alive = false }
  }, [wanted])
  return markets
}

/** The names of the list's sections: a press brings one to the top, and scrolling marks the one that is there. */
function Sections({ items, here, onGo }) {
  const ids = new Set(items.map((it) => it.section))
  return (
    <div className={styles.sections} role="group" aria-label="Go to">
      {SLASH_SECTIONS.filter((s) => ids.has(s.id)).map((s) => (
        <button key={s.id} type="button" className={styles.section} aria-current={s.id === here || undefined} onClick={() => onGo(s.id)}>{s.label}</button>
      ))}
    </div>
  )
}

// `via` names the door for `block_inserted` ('palette', or 'phone_plus' when the phone "+" opened it).
export default function WidgetPalette({ editor, onClose, returnFocusTo, via = 'palette' }) {
  const isTouch = useIsTouch()
  const menuId = useId()
  const [query, setQuery] = useState('')
  const [row, setRow] = useState(null)      // the row whose form is open
  const [at, setAt] = useState(-1)          // the marked row; none until something is typed or an arrow is pressed
  const [here, setHere] = useState('text')  // the section at the top of the list
  const [, drawAgain] = useState(0)
  const followRef = useRef(false)
  const panelRef = useRef(null)
  const searchRef = useRef(null)
  const items = menuItems(query, editor)

  // The member's own widgets, routines and trades load behind the first list; the rows join it when they are in.
  useEffect(() => {
    let on = true
    menuLoads().then(() => { if (on) drawAgain((n) => n + 1) })
    return () => { on = false }
  }, [])

  // The cursor goes to the search field at once. A sheet takes focus itself, and a phone's keyboard stays down until asked for.
  useEffect(() => { if (!row && !isTouch) searchRef.current?.focus() }, [row, isTouch])

  // Escape and × hand focus back to what opened the panel: the named button first (one that keeps the editor's selection on
  // a press never holds focus itself), else whatever held focus when the panel was first drawn.
  const openerRef = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const dismiss = () => {
    const opener = returnFocusTo?.current || openerRef.current
    onClose?.()
    if (opener && opener !== document.body && opener.isConnected) opener.focus?.()
  }
  const act = useRef({})
  useEffect(() => { act.current = { dismiss, close: onClose } })

  // Under its button, inside the note, and never past the bottom of the screen.
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const box = el.offsetParent?.getBoundingClientRect?.()
    const door = returnFocusTo?.current?.getBoundingClientRect?.()
    if (box && door?.width) el.style.left = `${Math.round(Math.max(8, Math.min(door.left - box.left, box.width - el.offsetWidth - 8)))}px`
    el.style.setProperty('--palette-top', `${Math.max(0, Math.round(el.getBoundingClientRect().top))}px`)
  }, [isTouch, returnFocusTo])

  useEffect(() => {
    if (isTouch) return undefined
    const onKey = (e) => {
      // An open choice list closes itself first.
      if (e.key === 'Escape' && !panelRef.current?.querySelector('[aria-haspopup][aria-expanded="true"]')) { e.stopPropagation(); act.current.dismiss(); return }
      if (e.key !== 'Tab') return
      const nodes = panelRef.current?.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input')
      if (!nodes?.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || returnFocusTo?.current?.contains(e.target) || e.target.closest?.('[role="listbox"]')) return
      act.current.close?.()
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
    }
  }, [isTouch, returnFocusTo])

  const insert = (item) => {
    // Closed first: a sheet gives focus back when it goes, and the caret must end up in the note.
    flushSync(() => { onClose?.() })
    insertRow(editor, item, via)
  }
  const choose = (item) => (item.asks ? setRow(item) : insert(item))
  const onSearchKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!items.length) return
      followRef.current = true
      setAt((i) => (e.key === 'ArrowDown' ? (i + 1) % items.length : (Math.max(i, 0) + items.length - 1) % items.length))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (items[at]) choose(items[at])
    }
  }

  const listOf = () => document.getElementById(menuId)
  const goTo = (section) => {
    const list = listOf()
    const label = list?.querySelector(`[data-slash-label="${section}"]`)
    if (label) list.scrollTop += label.getBoundingClientRect().top - list.getBoundingClientRect().top - 4
    setHere(section)
  }
  const onListScroll = (e) => {
    const list = e.currentTarget
    const labels = [...list.querySelectorAll('[data-slash-label]')]
    if (!labels.length) return
    const top = list.getBoundingClientRect().top + 24
    const end = list.scrollTop + list.clientHeight >= list.scrollHeight - 2
    const now = end ? labels[labels.length - 1] : labels.filter((l) => l.getBoundingClientRect().top <= top).pop() || labels[0]
    setHere(now.dataset.slashLabel)
  }

  const none = items.length ? null : noMatchLines(query) || { title: 'Nothing by that name.' }
  const body = (
    <>
      <div className={styles.head}>
        {row ? (
          <>
            <button type="button" className={styles.icon} onClick={() => setRow(null)} aria-label="Back to the list"><UIcon name="chevronLeft" {...TOOLBAR_ICON} /></button>
            <span className={styles.title}>{row.title}</span>
          </>
        ) : (
          <label className={styles.search}>
            <UIcon name="search" {...TOOLBAR_ICON} />
            <input ref={searchRef} value={query} placeholder="Search" autoComplete="off" spellCheck={false}
              role="combobox" aria-label="Search what to insert" aria-expanded="true" aria-autocomplete="list" aria-controls={menuId}
              aria-activedescendant={items[at] ? `${menuId}-opt-${at}` : undefined}
              onChange={(e) => { setQuery(e.target.value); setAt(e.target.value.trim() ? 0 : -1) }} onKeyDown={onSearchKey} />
          </label>
        )}
        <button type="button" className={styles.icon} onClick={dismiss} aria-label="Close insert panel"><UIcon name="x" {...TOOLBAR_ICON} /></button>
      </div>
      {!row && !query.trim() && <Sections items={items} here={here} onGo={goTo} />}
      {row ? <RowForm key={row.title} row={row} editor={editor} onInsert={insert} />
        : none ? <p className={styles.none} role="status">{none.title}{none.where && ` ${none.where}`}</p>
          : <SlashRows items={items} menuId={menuId} name="What to insert" className={styles.rows} selected={at} followRef={followRef}
              press="onClick" sections={!query.trim()} onHover={setAt} onChoose={choose} onScroll={onListScroll} />}
    </>
  )

  if (isTouch) {
    return (
      <Sheet open onClose={onClose} variant="bottom-sheet" ariaLabel={INSERT_PANEL} returnFocusTo={returnFocusTo} bodyClassName={styles.sheet}>
        {body}
      </Sheet>
    )
  }
  return <div ref={panelRef} className={styles.panel} role="dialog" aria-label={INSERT_PANEL} contentEditable={false}>{body}</div>
}
