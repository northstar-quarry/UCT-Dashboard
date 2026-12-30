import { useEffect, useId, useMemo, useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import useJ2NoteFolders from '../../hooks/useJ2NoteFolders'
import TagSuggestInput from './TagSuggestInput'
import { MenuRows, useMenuButton } from './NewNoteMenu'
import { EXPORT_FORMATS } from './export/exportFormats'
import { bulkActionsChordLabel } from '../../lib/bulkActionsShortcut'
import styles from './BulkActionBar.module.css'

/** Left and Right move the roving stop; the ends hold rather than wrap. Up and Down belong to the menus. */
const MOVES = { ArrowRight: 1, ArrowLeft: -1 }

/** "Parent / Child" for every folder, sorted by that path. */
export function folderPathOptions(folders) {
  const byId = new Map((folders || []).map((f) => [f.id, f]))
  const pathOf = (f) => {
    const parts = []
    const seen = new Set()
    let cur = f
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      parts.unshift(cur.name)
      cur = cur.parentId ? byId.get(cur.parentId) : null
    }
    return parts.join(' / ')
  }
  return (folders || [])
    .map((f) => ({ id: f.id, path: pathOf(f) }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export const UNFILED_VALUE = '__unfiled__'

/**
 * The bar that appears once one or more notes are selected (list and table
 * views, the Archive and the Trash): how many, "Select all", then "Move to",
 * "Tags" and one "…" with the rest, and × to clear the selection. In the Trash
 * it holds Restore; in the Archive Unarchive leads and the "…" follows.
 *
 * ⛔⛔ REACHING A FOLDER IS NOT MOVING (review B1). A closed, focused native
 * <select> changes its value on an arrow key, so an arrow once refiled the whole
 * selection. "Move to" is a menu button: the arrows walk its rows, and only a
 * press (a click, Enter or Space on a row) moves the notes. The move can be undone
 * (NotebookTab's notice).
 *
 * `role="group"`, not "toolbar" (review N4): the count and "Select all" are plain
 * Tab stops. The three action buttons are one roving stop (13Q-5): Left, Right,
 * Home and End move between them.
 *
 * ⛔ EXPORT OFFERS EVERY FORMAT (wave 9, lane 9D, D1). "Export as" opens the
 * menu's second view with `EXPORT_FORMATS`, the ONE vocabulary the Export dialog
 * and each note's Export menu read, each described by what it keeps. Choosing one
 * calls `onExport(<format id>)`.
 *
 * ⛔ F4 / A2R-04 (WCAG 2.4.3): Escape closes what is open first (a menu, the tag
 * panel), with focus back on its button, and is marked handled; only an Escape with
 * nothing open is left to the page, where it clears the selection. A key an inner
 * control already handled (the tag field closing its suggestion list) is left alone.
 *
 * ⛔ It never reports outcomes itself. The sentence that says what happened
 * (and the Undo after a trash) is rendered by NotebookTab, OUTSIDE this bar,
 * because the bar unmounts the moment the selection empties — a message owned
 * by the control that fired it would be destroyed in the same commit that set
 * it (the joystick "Hide" toast defect, recorded in CLAUDE.md).
 */
export default function BulkActionBar({
  count,
  totalInView,
  allSelected,
  onSelectAll,
  onClear,
  trashView = false,
  /** Wave 6: the Archived entry — its notes can be brought back, exported or trashed. */
  archiveView = false,
  busy = false,
  selectedTags = [],
  /** The member's tag tree nodes (`{path, key, total}`), for suggestions. */
  tagNodes = [],
  onMove,
  onAddTag,
  onRemoveTag,
  onFavorite,
  onUnfavorite,
  /** Called with the chosen format's id (`EXPORT_FORMATS[].id`). */
  onExport,
  onTrash,
  onRestore,
  onArchive,
  onUnarchive,
}) {
  const { folders } = useJ2NoteFolders()
  const folderOptions = useMemo(() => folderPathOptions(folders), [folders])
  const [tagsOpen, setTagsOpen] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const tagPanelId = useId()
  const tagsToggleRef = useRef(null)
  const barRef = useRef(null)
  const moveMenu = useMenuButton()
  const moreMenu = useMenuButton()
  // 13Q-5: the ONE action button in the Tab order right now; the rest carry `tabIndex=-1` and are reached by Left and
  // Right. A busy/disabled button is skipped: it was never reachable by Tab either.
  const [activeAction, setActiveAction] = useState(0)
  const rovingActions = () => (barRef.current
    ? [...barRef.current.querySelectorAll('[data-bulk-action]')].filter((el) => !el.disabled)
    : [])
  useEffect(() => {
    const list = rovingActions()
    if (!list.length) return
    const idx = Math.min(activeAction, list.length - 1)
    if (idx !== activeAction) { setActiveAction(idx); return }
    list.forEach((el, i) => { el.tabIndex = i === idx ? 0 : -1 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trashView, archiveView, busy, activeAction])

  // one thing open at a time
  const menuOpen = moveMenu.open || moreMenu.open
  useEffect(() => { if (menuOpen) setTagsOpen(false) }, [menuOpen])

  const submitTag = (e) => {
    e.preventDefault()
    const t = tagDraft.trim()
    if (!t || busy) return
    onAddTag(t)
    setTagDraft('')
  }

  const onBarKeyDown = (e) => {
    if (e.key === 'Escape' && !e.isDefaultPrevented()) {
      if (!tagsOpen) return
      e.preventDefault()
      e.stopPropagation()
      setTagsOpen(false)
      tagsToggleRef.current?.focus()
      return
    }
    if (!(e.key in MOVES) && e.key !== 'Home' && e.key !== 'End') return
    // Only a key that came FROM an action button (never the tag field's).
    const from = e.target.closest?.('[data-bulk-action]')
    const list = from ? rovingActions() : []
    const at = list.indexOf(from)
    if (at < 0) return
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1
      : Math.min(list.length - 1, Math.max(0, at + MOVES[e.key]))
    if (to === at && e.key in MOVES) return
    e.preventDefault()
    setActiveAction(to)
    list[to].focus()
  }

  const moveItems = [
    { key: UNFILED_VALUE, label: 'Unfiled', run: () => onMove(null, 'Unfiled') },
    ...folderOptions.map((f) => ({ key: f.id, label: f.path, run: () => onMove(f.id, f.path) })),
  ]
  const exportItem = {
    key: 'export', label: 'Export as', childLabel: 'Export the selected notes as',
    children: EXPORT_FORMATS.map((f) => ({
      key: f.id, label: f.menuLabel, run: () => onExport(f.id),
      render: (rowProps, content) => <button {...rowProps} title={f.keeps}>{content}</button>,
    })),
  }
  const trashItem = { key: 'trash', label: 'Move to Trash', run: onTrash, className: styles.danger }
  const moreItems = archiveView ? [exportItem, trashItem] : [
    { key: 'favorite', label: 'Add to favorites', run: onFavorite },
    { key: 'unfavorite', label: 'Remove from favorites', run: onUnfavorite },
    exportItem,
    { key: 'archive', label: 'Archive', run: onArchive },
    trashItem,
  ]

  return (
    <div
      ref={barRef}
      className={styles.bar}
      role="group"
      aria-label="Actions for the selected notes"
      onKeyDown={onBarKeyDown}
      data-bulk-bar=""
    >
      <span className={styles.count} aria-live="polite">
        {count} selected
      </span>
      {/* 13Q-5: the jump shortcut, said once to a screen reader when the bar appears; the first action's title shows it. */}
      <span className="sr-only" aria-live="polite">
        {bulkActionsChordLabel()} jumps here
      </span>
      {!allSelected && totalInView > count && (
        <button type="button" className={styles.action} onClick={onSelectAll} disabled={busy}
          aria-label={`Select all ${totalInView} shown`}>
          Select all {totalInView}
        </button>
      )}

      <div className={styles.actions}>
        {trashView ? (
          <button type="button" className={styles.action} onClick={onRestore} disabled={busy} data-bulk-action="">
            Restore
          </button>
        ) : (
          <>
            {archiveView ? (
              // Archive is not trash: bringing a note back puts it exactly where it was, in its own folder.
              <button type="button" className={styles.action} onClick={onUnarchive} disabled={busy} data-bulk-action="">
                Unarchive
              </button>
            ) : (
              <>
                <span className={styles.slot}>
                  <button {...moveMenu.triggerProps} type="button" className={styles.action} disabled={busy}
                    title={`Move the selected notes to a folder (${bulkActionsChordLabel()} jumps here)`}
                    data-bulk-action="" data-bulk-move="">
                    Move to <UIcon name="chevronDown" {...TOOLBAR_ICON} />
                  </button>
                  {moveMenu.open && (
                    <div {...moveMenu.menuProps} aria-label="Folder to move the selected notes to">
                      <MenuRows menu={moveMenu} items={moveItems} />
                    </div>
                  )}
                </span>
                <button
                  ref={tagsToggleRef}
                  type="button"
                  className={styles.action}
                  aria-expanded={tagsOpen}
                  aria-controls={tagPanelId}
                  onClick={() => setTagsOpen((o) => !o)}
                  disabled={busy}
                  data-bulk-action=""
                >
                  Tags
                </button>
              </>
            )}
            <span className={styles.slot}>
              <button {...moreMenu.triggerProps} type="button" className={styles.icon} disabled={busy}
                aria-label="Options for the selected notes" title="Options for the selected notes" data-bulk-action="">
                <UIcon name="more" {...TOOLBAR_ICON} />
              </button>
              {moreMenu.open && (
                <div {...moreMenu.menuProps} aria-label="Options for the selected notes">
                  <MenuRows menu={moreMenu} items={moreItems} label="Options for the selected notes" />
                </div>
              )}
            </span>
          </>
        )}
        {busy && <span className={styles.busy} role="status">Working…</span>}
      </div>
      <button type="button" className={`${styles.icon} ${styles.close}`} onClick={onClear} disabled={busy}
        aria-label="Clear the selection (Esc)" title="Clear the selection (Esc)">
        <UIcon name="x" {...TOOLBAR_ICON} />
      </button>

      {!trashView && !archiveView && tagsOpen && (
        <div id={tagPanelId} className={styles.tagPanel}>
          <form className={styles.tagForm} onSubmit={submitTag}>
            {/* Suggests the member's own tags, hierarchy first — "res" offers
                research/semis; "research/" offers what sits below it. */}
            <TagSuggestInput
              value={tagDraft}
              onChange={setTagDraft}
              nodes={tagNodes}
              disabled={busy}
              ariaLabel="Tag to add to the selected notes"
            />
            <button type="submit" className={styles.soft} disabled={busy || !tagDraft.trim()}>
              Add tag
            </button>
          </form>
          {selectedTags.length > 0 ? (
            <div className={styles.removeRow}>
              <span className={styles.removeLabel}>Remove:</span>
              {selectedTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={styles.tagChip}
                  onClick={() => onRemoveTag(t)}
                  disabled={busy}
                  aria-label={`Remove the tag ${t} from the selected notes`}
                >
                  #{t}
                  <UIcon name="x" {...TOOLBAR_ICON} />
                </button>
              ))}
            </div>
          ) : (
            <p className={styles.hint}>None of the selected notes has a tag yet.</p>
          )}
        </div>
      )}
    </div>
  )
}
