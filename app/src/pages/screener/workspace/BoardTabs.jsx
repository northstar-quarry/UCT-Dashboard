// The boards, as the Charts page draws its layouts: browser tabs on the top bar, + for a new one.
// Right-click a tab (or hold it on touch) for rename, duplicate, move and delete; double-click renames. The
// Layouts menu beside the tabs has the same for the open board, in sight on every device.
import { useEffect, useRef, useState } from 'react'
import Input from '../../../components/ui/Input'
import UIcon from '../../../components/ui/UIcon'
import { useLongPressBinder } from '../../../components/mobile/useLongPress'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
import dock from '../../charts/LayoutDock.module.css'
import { MAX_BOARDS, MAX_NAME } from './boardModel'
import css from './Workspace.module.css'

function TabMenu({ at, boards, full, api, onRename, onClose }) {
  const ref = useRef(null)
  useKeepOnScreen(ref, true)
  const [sure, setSure] = useState(false)
  useEffect(() => {
    ref.current.querySelector('button:not([disabled])')?.focus()
    const away = e => { if (!ref.current?.contains(e.target)) onClose() }
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [onClose])
  const i = boards.findIndex(b => b.id === at.id)
  const onKeyDown = e => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...ref.current.querySelectorAll('button:not([disabled])')]
    items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  const item = (label, off, fn, danger = false) => (
    <button type="button" role="menuitem" className={`${dock.menuItem}${danger ? ` ${dock.menuDanger}` : ''}`} disabled={off} onClick={() => { fn(); onClose() }}>{label}</button>
  )
  return (
    <div ref={ref} role="menu" aria-label={`${boards[i]?.name || 'Board'} board`} className={dock.menu} data-testid="board-tab-menu"
      style={{ position: 'fixed', left: Math.min(at.x, window.innerWidth - 200), top: at.y, bottom: 'auto' }} onKeyDown={onKeyDown}>
      {item('Rename', false, () => onRename(at.id))}
      {item('Duplicate', full, () => api.duplicateBoard(at.id))}
      {item('Move left', i <= 0, () => api.moveBoard(at.id, i - 1))}
      {item('Move right', i >= boards.length - 1, () => api.moveBoard(at.id, i + 1))}
      <div className={dock.menuDiv} />
      {sure ? item('Delete?', false, () => api.deleteBoard(at.id), true)
        : <button type="button" role="menuitem" className={`${dock.menuItem} ${dock.menuDanger}`} disabled={boards.length <= 1} onClick={() => setSure(true)}>Delete</button>}
    </div>
  )
}

// `naming` ({ id, text } or null) is the page's: the Layouts menu renames in the tab too. `full`: no more boards can be
// made, which the ones on the other side (sides.js) count for too.
export default function BoardTabs({ boards, openId, api, onPick, naming, setNaming, onNew, full = boards.length >= MAX_BOARDS }) {
  const [menu, setMenu] = useState(null) // { id, x, y }
  const strip = useRef(null)
  const press = useLongPressBinder()
  const rename = id => setNaming({ id, text: boards.find(b => b.id === id)?.name || '' })
  const endName = save => { if (save && naming.text.trim()) api.renameBoard(naming.id, naming.text); setNaming(null) }
  // The open board's tab is always in view, in a window made smaller too; only the strip scrolls, never the page.
  useEffect(() => {
    const el = strip.current
    const show = () => {
      const tab = el?.querySelector('[aria-selected="true"]')
      if (!tab) return
      const left = tab.offsetLeft - el.offsetLeft
      if (left < el.scrollLeft) el.scrollLeft = left
      // one wider than the strip shows how its name starts
      else if (left + tab.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.min(left, left + tab.offsetWidth - el.clientWidth)
    }
    show()
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const sized = new ResizeObserver(show)
    sized.observe(el)
    return () => sized.disconnect()
  }, [openId, boards.length])
  const onKeyDown = i => e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const row = strip.current
    onPick(boards[(i + (e.key === 'ArrowRight' ? 1 : -1) + boards.length) % boards.length].id)
    requestAnimationFrame(() => row.querySelector('[aria-selected="true"]')?.focus())
  }
  return (
    <div className={`${dock.dock} ${css.dock}`}>
      <div ref={strip} className={`${dock.strip} ${css.strip}`} role="tablist" aria-label="Boards">
        {boards.map((b, i) => (naming?.id === b.id ? (
          <span key={b.id} className={`${dock.item} ${dock.itemCreating}`}>
            <Input className={dock.nameInput} value={naming.text} maxLength={MAX_NAME} aria-label="Board name" autoFocus onFocus={e => e.target.select()}
              onChange={e => setNaming({ id: b.id, text: e.target.value })} onBlur={() => endName(true)}
              onKeyDown={e => { if (e.key === 'Enter') endName(true); if (e.key === 'Escape') { e.stopPropagation(); endName(false) } }} />
          </span>
        ) : (
          <button key={b.id} type="button" role="tab" aria-selected={b.id === openId} tabIndex={b.id === openId ? 0 : -1}
            className={`${dock.item} ${b.id === openId ? dock.itemActive : ''}`} title="Right-click for more, double-click to rename"
            onClick={() => onPick(b.id)} onDoubleClick={() => rename(b.id)} onKeyDown={onKeyDown(i)}
            {...press(e => { e.preventDefault?.(); setMenu({ id: b.id, x: e.clientX, y: e.clientY }) })}>
            <span className={dock.label}>{b.name}</span>
          </button>
        )))}
      </div>
      <button type="button" className={`${dock.ctl} ${css.plus}`} aria-label="New board" title="New board" disabled={full}
        onClick={onNew}><UIcon name="plus" size={14} gold={false} /></button>
      {menu && <TabMenu at={menu} boards={boards} full={full} api={api} onRename={rename} onClose={() => setMenu(null)} />}
    </div>
  )
}
