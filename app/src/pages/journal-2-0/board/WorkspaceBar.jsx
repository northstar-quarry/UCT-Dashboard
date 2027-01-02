// The Journal's one bar, as the Charts board has one: the boards as tabs on the left; on the right what the open one is
// narrowed to, the account, one Customize button for everything that can be changed, and "Log trade", the one filled
// button. Under it, only when there is something to say, what the board is filtered to.
import { useEffect, useRef, useState } from 'react'
import { useLongPressBinder } from '../../../components/mobile/useLongPress'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import WorkspaceShotButton from '../../charts/WorkspaceShotButton'
import AccountSelector from '../components/accounts/AccountSelector'
import LogTradeButton from '../LogTradeButton'
import { AgentDockButton } from '../../../agent/AgentProvider'
import { useAgentApp } from '../../../agent/agentApp'
import { MAX_BOARDS, MAX_NAME, stripMore, stripScroll } from './boardModel'
import { RANGES } from './widgetRegistry'
import { CLEARED, chosenFilters } from './filters'
import MenuButton from './MenuButton'
import { ownDays, ownWords } from '../lib/rangeDays'
import { watchSize } from '../lib/watchers'
import s from './Board.module.css'

const RANGE_OPTIONS = RANGES.map(([value, label]) => ({ value, label }))
const AFTER_ALL = RANGES.findIndex(([value]) => value === 'all') + 1
const CUSTOM = 'custom'
/** The date menu: the ranges with a name and, after "All time", the way to two days of the member's own; the days themselves stand before
 *  it while the board is on them. */
const rangeOptions = range => [
  ...RANGE_OPTIONS.slice(0, AFTER_ALL),
  ...(ownDays(range) ? [{ value: range, label: ownWords(range) }] : []),
  { value: CUSTOM, label: 'Custom dates' },
  ...RANGE_OPTIONS.slice(AFTER_ALL),
]

// A board tab's right-click menu (the Charts layout dock's): rename, duplicate, move, delete. Undo brings back a delete.
// `onClose(id)`: it closes with the keyboard in it, which goes to that board's tab, or with '' to the open one's.
function TabMenu({ menu, boards, api, onRename, onClose }) {
  const ref = useRef(null)
  useKeepOnScreen(ref, true)
  useEffect(() => {
    ref.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus()
    const away = (e) => { if (!ref.current?.contains(e.target)) onClose() }
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [onClose])
  const at = boards.boards.findIndex(b => b.id === menu.id)
  const full = boards.boards.length >= MAX_BOARDS
  const run = (fn, to) => () => { fn(); onClose(to) }
  const items = [
    ['Rename', false, () => onRename(menu.id)],                 // its field takes the keyboard
    ['Duplicate', full, () => api.duplicateBoard(menu.id), ''],
    ['Move left', at <= 0, () => api.moveBoard(menu.id, at - 1), menu.id],
    ['Move right', at >= boards.boards.length - 1, () => api.moveBoard(menu.id, at + 1), menu.id],
    ['Delete', boards.boards.length <= 1, () => api.deleteBoard(menu.id), ''],
  ]
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(menu.id); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const live = [...ref.current.querySelectorAll('[role="menuitem"]:not([disabled])')]
    const i = live.indexOf(document.activeElement)
    live[(i + (e.key === 'ArrowDown' ? 1 : -1) + live.length) % live.length]?.focus()
  }
  return (
    <div ref={ref} className={s.tabMenu} role="menu" aria-label={`${boards.boards[at]?.name || 'Board'} board`} style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 176)), top: menu.y }} onKeyDown={onKey}
      data-testid="board-tab-menu">
      {items.map(([name, off, fn, to]) => <button key={name} type="button" role="menuitem" className={s.tabMenuItem} disabled={off} onClick={run(fn, to)}>{name}</button>)}
    </div>
  )
}

/** `openId`: the board on screen, or null while a page is shown that no board stands for. */
function BoardTabs({ boards, openId, api, onPick }) {
  // The open board's tab is always in view: a board made, duplicated or opened from the Boards window may sit past the
  // edge of the strip. Only the strip scrolls, never the page.
  const strip = useRef(null)
  const [menu, setMenu] = useState(null)           // { id, x, y }
  const boardTabPress = useLongPressBinder()       // the same menu from a 500 ms hold on touch
  const [renaming, setRenaming] = useState(null)   // the board whose tab is a name field
  const [draft, setDraft] = useState('')
  const start = (id) => { setDraft(boards.boards.find(b => b.id === id)?.name || ''); setRenaming(id) }
  const openName = boards.boards.find(b => b.id === openId)?.name     // a longer name needs the strip moved again
  const end = (save) => { if (save && renaming && draft.trim()) api.renameBoard(renaming, draft); setRenaming(null) }
  // The keyboard goes back to the tab whose menu or name field closed ('': the open one's). A frame later, because a tab that is moved in the
  // strip loses it. Until 2026-12-31 it went nowhere, and the next press of Tab could start at the top of the page.
  const backTo = id => requestAnimationFrame(() => strip.current?.querySelector(id ? `[data-board="${id}"]` : '[role="tab"][tabindex="0"]')?.focus())
  useEffect(() => {
    const el = strip.current
    if (!el) return undefined
    const show = () => {
      const tab = el.querySelector('[role="tab"][aria-selected="true"]')
      if (!tab) return
      const next = stripScroll(el.scrollLeft, el.clientWidth, tab.offsetLeft - el.offsetLeft, tab.offsetWidth)
      if (next !== el.scrollLeft) el.scrollLeft = next
    }
    show()
    // The strip narrows when what is beside it grows (an account with a longer name, a smaller window).
    return watchSize(el, show)
  }, [openId, boards.boards.length, openName, renaming])
  // The end that hides a tab fades, and a mouse wheel moves the strip: its scroll bar is not shown, so a mouse had no way
  // to a tab past the edge, and nothing said there was one.
  useEffect(() => {
    const el = strip.current
    if (!el) return undefined
    const mark = () => {
      const more = stripMore(el.scrollLeft, el.clientWidth, el.scrollWidth)
      if (more) el.dataset.more = more
      else delete el.dataset.more
    }
    const wheel = (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY     // 1: a mouse that counts lines, not pixels
    }
    mark()
    el.addEventListener('scroll', mark, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    const stop = watchSize(el, mark)
    return () => { el.removeEventListener('scroll', mark); el.removeEventListener('wheel', wheel); stop() }
  }, [boards.boards, renaming])
  const reach = openId || boards.boards[0].id      // the one tab the Tab key stops on
  return (
    <>
      <div className={s.tabs} role="tablist" aria-label="Boards" ref={strip}>
        {boards.boards.map((b, at) => (renaming === b.id ? (
          <input key={b.id} className={`${s.input} ${s.tabName}`} value={draft} maxLength={MAX_NAME} aria-label="Board name" autoFocus
            onChange={e => setDraft(e.target.value)} onBlur={() => end(true)}
            onKeyDown={(e) => { if (e.key === 'Enter') { end(true); backTo(b.id) } if (e.key === 'Escape') { e.stopPropagation(); end(false); backTo(b.id) } }} />
        ) : (
          <button key={b.id} type="button" role="tab" className={s.tab} data-name={b.name} data-board={b.id} aria-selected={b.id === openId} tabIndex={b.id === reach ? 0 : -1}
            aria-haspopup="menu" title="Right-click for more, double-click to rename"
            onClick={() => onPick(b.id)} onDoubleClick={() => start(b.id)}
            {...boardTabPress((e) => { e.preventDefault(); setMenu({ id: b.id, x: e.clientX, y: e.clientY }) })}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
              const next = boards.boards[(at + (e.key === 'ArrowRight' ? 1 : -1) + boards.boards.length) % boards.boards.length]
              e.preventDefault()
              onPick(next.id)
              requestAnimationFrame(() => strip.current?.querySelector('[aria-selected="true"]')?.focus())
            }}>{b.name}</button>
        )))}
      </div>
      {menu && <TabMenu menu={menu} boards={boards} api={api} onRename={start} onClose={(to = null) => { setMenu(null); if (to !== null) backTo(to) }} />}
    </>
  )
}

const NO_FILTERS = 'No filters yet: every trade counts.'

/** The tabs of the one Customize window (windows.jsx), each a kind of `open`. */
const CUSTOMIZE = ['picker', 'boards', 'settings']

/** `filterable` / `dated`: a widget on the open board follows the filters / the dates; a control nothing obeys is not
 *  shown. `show(kind, event)` opens a window; `open` is the one that is open. `menu`: the rest of the Journal.
 *  Left: where the member is. Right: what the board is narrowed to, whose trades, and the one thing most often done. */
export default function WorkspaceBar({ boards, openId, api, onPick, open, show, onClose, view, filterable, dated, note, noteHint, phone, tablet, getBoard, menu, moreRef, logRef = null }) {
  const chips = filterable ? chosenFilters(boards.settings) : []
  const onBoard = openId !== null
  const customizing = CUSTOMIZE.includes(open?.kind) && !open.into
  const customize = e => (customizing ? onClose() : show(onBoard ? 'picker' : 'boards', e))
  const moving = onBoard && tablet && boards.edit
  const pictures = onBoard && !phone && Boolean(getBoard)      // the Notebook's tab shows its page, and until 2027-01-01 the picture of that always failed
  // While the filters are open beside the board their line under the bar is already there: ticking the first one must
  // not push the window down under the pointer (a press on Done after typing a symbol used to land on nothing).
  const narrowing = open?.kind === 'filters' && !phone && !tablet
  const shot = useRef(null)
  // A phone's bar has no room for the UCT Agent's button (it stood alone on a second row, 2026-12-29): it is a row of the
  // menu there, by the button's own rule for who sees it (AgentProvider.jsx AgentDockButton).
  const agent = useAgentApp()
  const asks = phone && agent?.allowed && agent.page && !agent.page.owned
  const ruled = menu.items.findIndex(it => it.line), apart = ruled < 0 ? menu.items.length : ruled   // where the ruled group starts
  const icon = (name, size = 14) => <UIcon name={name} size={size} gold={false} />
  // The two fields stand in the filter window, which opens at them. The menu has given the keyboard back to its button by now.
  const pickRange = (range) => {
    if (range !== CUSTOM) api.setSetting('range', range)
    else if (open?.kind !== 'filters' || open.id !== 'dates') show('filters', { currentTarget: document.activeElement }, 'dates')
  }
  return (
    <div className={s.head} data-journal-bar="" data-menus="theme" data-quiet={!filterable && !dated && !boards.canUndo && !moving ? '' : undefined}>
      <div className={s.top}>
        <BoardTabs boards={boards} openId={openId} api={api} onPick={onPick} />
        {!phone && <button type="button" className={s.addTab} aria-label="Add a board" title="Add a board" aria-expanded={open?.kind === 'boards' && open.id === 'add'} onClick={e => show('boards', e, 'add')}>{icon('plus', 15)}</button>}
        <div className={s.actions}>
          {boards.canUndo && <button type="button" className={s.btn} onClick={() => api.undo()}>{icon('refresh')}Undo</button>}
          {dated && <ChoiceMenu ariaLabel="Date range for this board" value={view.range} options={rangeOptions(view.range)} onChange={pickRange} tall />}
          {filterable && <button type="button" className={s.btn} aria-expanded={open?.kind === 'filters'} aria-pressed={chips.length > 0} onClick={e => (open?.kind === 'filters' ? onClose() : show('filters', e))}>{icon('screener')}{chips.length ? `Filter · ${chips.length}` : 'Filter'}</button>}
        </div>
        <div className={s.right}>
          {!phone && <AgentDockButton />}
          <span className={s.acct}><AccountSelector onNewAccount={menu.newAccount} /></span>
          {!phone && (moving
            ? <button type="button" className={s.btn} aria-pressed="true" onClick={() => api.setEdit(false)}>{icon('check')}Done moving</button>
            : <button type="button" className={s.btn} aria-expanded={customizing} onClick={customize} data-testid="customize">{icon('sliders')}Customize</button>)}
          <span className={s.log}><LogTradeButton buttonClass={`${s.btn} ${s.btnMain}`} stay openRef={logRef} /></span>
          <span className={s.moreAt}>
            <MenuButton label="More" menuLabel="More for the Journal" className={`${s.btn} ${s.more}`} testId="journal-more-menu" buttonRef={moreRef} buttonProps={{ 'data-journal-help': '' }}
              items={[...(phone ? [{ label: 'Customize', icon: 'sliders', run: el => customize({ currentTarget: el }) }] : []),
                ...(asks ? [{ label: 'UCT Agent', icon: 'sparkle', run: () => agent.setOpen(!agent.open) }] : []),
                ...menu.items.slice(0, apart).map((it, i) => (i === 0 && phone ? { ...it, line: true } : it)),
                ...(pictures ? [{ label: 'Picture of this board', icon: 'camera', run: () => shot.current?.() }] : []),
                ...menu.items.slice(apart)]} />
            {/* The Charts board's own screenshot: copy or download the board as a picture. Its window opens under this button. */}
            {pictures && <span className={s.shot}><WorkspaceShotButton getBoard={getBoard} layoutName={boards.board.name} runRef={shot} /></span>}
          </span>
        </div>
      </div>
      {(chips.length > 0 || note || narrowing) && (
        <div className={s.status} data-testid="board-status">
          {chips.map(c => (
            <button key={`${c.key}:${c.value}`} type="button" className={s.chip} aria-label={`Stop filtering by ${c.label}`} onClick={() => api.setSetting(...c.off)}>{c.label}{icon('x', 10)}</button>
          ))}
          {chips.length > 1 && <button type="button" className={s.quiet} onClick={() => Object.entries(CLEARED).forEach(([k, v]) => api.setSetting(k, v))}>Clear filters</button>}
          <span className={s.barNote} role="status" title={noteHint}>{note || (narrowing && !chips.length ? NO_FILTERS : '')}</span>
        </div>
      )}
    </div>
  )
}
