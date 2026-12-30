// The head of an AI window (the note's, NoteAiPanel.jsx, and the whole Notebook's, NotebookAiPanel.jsx): its parts as tabs, a ×, and
// one line that says what the open part reads or does. A window with a single part shows that part's name.
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import board from '../../board/Board.module.css'
import styles from './NoteAiPanel.module.css'

const plainTab = (id, props, name) => <button key={id} {...props}>{name}</button>

/**
 * @param tabs     [[id, name], …]
 * @param drawTab  `(id, props, name) => ReactNode`: a page that puts its walkthrough's marks on the tabs draws them itself
 * @param help     a "?" at the end of the line
 */
export default function AiHead({ tabs, at, onTab, onClose, reads, help = null, drawTab = plainTab, tabsRef }) {
  const onKey = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const to = tabs[(tabs.findIndex(([id]) => id === at) + step + tabs.length) % tabs.length][0]
    const strip = e.currentTarget
    onTab(to)
    requestAnimationFrame(() => strip.querySelector('[aria-selected="true"]')?.focus())
  }
  return (
    <>
      <div className={styles.head}>
        {tabs.length > 1 ? (
          <div ref={tabsRef} className={`${board.panelTabs} ${styles.tabs}`} role="tablist" aria-label="What AI does" onKeyDown={onKey}>
            {tabs.map(([id, name]) => drawTab(id, {
              type: 'button', role: 'tab', className: `${board.panelTab} ${styles.tab}`, 'aria-selected': id === at,
              tabIndex: id === at ? 0 : -1, onClick: () => onTab(id),
            }, name))}
          </div>
        ) : <h2 className={styles.title}>{tabs[0][1]}</h2>}
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close AI" title="Close (Esc)">
          <UIcon name="x" {...TOOLBAR_ICON} />
        </button>
      </div>
      {reads && <p className={styles.reads} data-testid="ai-reads">{reads}{help}</p>}
    </>
  )
}
