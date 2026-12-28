/**
 * Which columns a table shows, and in which order: a small window under the card's "…" button (or whatever opened it).
 *
 * A press on a row shows or hides that column. Its order is changed with the two arrows, or by dragging it (the platform's own drag
 * and drop, CAP-A12: the app's one drag mechanism). Dragging never works on a touch screen, so the arrows are the way there and with a
 * keyboard. The column a table cannot do without (the symbol) always comes first and is not listed. Nothing is saved here: the caller
 * is told what was chosen (hooks/useJ2ColumnPrefs.js).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useFollowButton from '../../../hooks/useFollowButton'
import { trapTabKey } from '../../../components/mobile/useFocusTrap'
import c from './ColumnsPicker.module.css'

const COLUMN_DRAG_TYPE = 'application/x-uct-j2-column'
const GAP = 8      // from the edge of the window

/** Move `key` to the slot `targetKey` occupies (arrayMove semantics); null when that moves nothing. */
// eslint-disable-next-line react-refresh/only-export-components
export function reorderKeys(keys, key, targetKey) {
  const from = keys.indexOf(key)
  const to = keys.indexOf(targetKey)
  if (from < 0 || to < 0 || from === to) return null
  const next = keys.slice()
  next.splice(to, 0, next.splice(from, 1)[0])
  return next
}

/** `opener`: the button it stands under, which gets the keyboard back. `noRoom`: keys of chosen columns the card is too narrow for just
 *  now (lib/fitColumns.js). */
export default function ColumnsPicker({ opener, columns, hiddenKeys, noRoom = [], onToggle, onReorder, onReset, onClose }) {
  const box = useRef(null)
  const [dragKey, setDragKey] = useState(null)
  const [dropKey, setDropKey] = useState(null)
  const doc = opener?.ownerDocument || document
  const fixed = columns.filter((col) => col.nonHideable)
  const listed = columns.filter((col) => !col.nonHideable)

  // Under its button, its right edge on the button's, moved so that all of it is on the screen. What is added to it later (a line about
  // columns there is no room for) makes its list scroll, not the window grow past the screen.
  const place = useCallback(() => {
    const el = box.current
    if (!el) return
    const win = doc.defaultView || window
    const from = opener?.getBoundingClientRect() || { bottom: GAP, right: win.innerWidth - GAP }
    const top = Math.max(GAP, Math.min(from.bottom + 4, win.innerHeight - GAP - el.offsetHeight))
    Object.assign(el.style, {
      top: `${top}px`,
      right: `${Math.max(GAP, Math.min(win.innerWidth - from.right, win.innerWidth - GAP - el.offsetWidth))}px`,
      maxHeight: `${win.innerHeight - GAP - top}px`,
      visibility: 'visible',
    })
  }, [opener, doc])
  useLayoutEffect(place, [place])
  useFollowButton(true, opener, place, onClose)
  useEffect(() => { box.current?.querySelector('input')?.focus() }, [])
  useEffect(() => {
    const away = (e) => { if (!box.current?.contains(e.target) && !opener?.contains(e.target)) onClose?.() }
    doc.addEventListener('pointerdown', away, true)
    return () => doc.removeEventListener('pointerdown', away, true)
  }, [doc, opener, onClose])

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); opener?.focus(); onClose?.() }
    if (e.key === 'Tab') trapTabKey(e, box.current)
  }
  const send = (keys) => { if (keys) onReorder([...fixed.map((col) => col.key), ...keys]) }
  const keys = listed.map((col) => col.key)
  const move = (i, by) => send(reorderKeys(keys, keys[i], keys[i + by]))

  const dragFor = (key) => ({
    onDragOver: (e) => {
      if (!dragKey) return
      e.preventDefault()
      try { e.dataTransfer.dropEffect = 'move' } catch { /* refused: the drop still works */ }
      if (dropKey !== key) setDropKey(key)
    },
    onDragLeave: (e) => { if (dropKey === key && !e.currentTarget.contains(e.relatedTarget)) setDropKey(null) },
    onDrop: (e) => {
      const from = dragKey || e?.dataTransfer?.getData?.(COLUMN_DRAG_TYPE) || null
      setDragKey(null)
      setDropKey(null)
      if (!from) return
      e.preventDefault()
      send(reorderKeys(keys, from, key))
    },
  })

  return createPortal(
    <div ref={box} className={c.box} role="dialog" aria-label="Column visibility and order" data-journal-window="" style={{ visibility: 'hidden' }} onKeyDown={onKeyDown}>
      <div className={c.head}>
        <span className={c.title}>Columns</span>
        <button type="button" className={c.reset} onClick={onReset}>Reset</button>
      </div>
      {noRoom.length > 0 && (
        <p className={c.noRoom} data-testid="no-room">
          {`No room at this width for ${columns.filter((col) => noRoom.includes(col.key)).map((col) => col.label).join(', ')}. Make the card wider to see ${noRoom.length === 1 ? 'it' : 'them'}.`}
        </p>
      )}
      <ul className={c.list}>
        {listed.map((col, i) => (
          <li key={col.key} className={c.row} data-column-key={col.key} {...dragFor(col.key)}
            style={{ opacity: dragKey === col.key ? 0.5 : 1, outline: dragKey != null && dragKey !== col.key && dropKey === col.key ? '1px dashed var(--set-outline)' : undefined }}>
            <label className={c.pick}>
              <input type="checkbox" checked={!hiddenKeys.has(col.key)} onChange={() => onToggle(col.key)} aria-label={`Show ${col.label}`} />
              <span>{col.label}</span>
            </label>
            <span className={c.moves}>
              <button type="button" className={c.move} disabled={i === 0} aria-label={`Move ${col.label} up`} title="Move up" onClick={() => move(i, -1)}>↑</button>
              <button type="button" className={c.move} disabled={i === listed.length - 1} aria-label={`Move ${col.label} down`} title="Move down" onClick={() => move(i, 1)}>↓</button>
              <button type="button" className={`${c.move} ${c.grip}`} draggable tabIndex={-1} aria-label={`Drag ${col.label}`} title="Drag to move"
                onDragStart={(e) => {
                  try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData(COLUMN_DRAG_TYPE, col.key) } catch { /* refused: dragKey is enough */ }
                  setDragKey(col.key)
                }}
                onDragEnd={() => { setDragKey(null); setDropKey(null) }}><span aria-hidden="true">⋮⋮</span></button>
            </span>
          </li>
        ))}
      </ul>
    </div>, doc.body)
}
