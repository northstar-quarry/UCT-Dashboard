/**
 * Every keyboard shortcut of the Journal, in one window (`?`, or "Keyboard shortcuts" in the bar's menu). Only keys that work are
 * named: the letters that once added a trade are the drawing tools of the chart a board may hold (2026-12-28).
 *
 * ⛔ It loads on its first open, through ShortcutCheatSheetDoor.jsx, never with the page.
 */
import Sheet from '../../../components/mobile/Sheet'
import { altKeyLabel, homeEndKeys, modKeyLabel, replaceChordKeys } from '../lib/platform'
import styles from './ShortcutCheatSheet.module.css'

// ⛔ `sequence: true` is what makes a row read "g then o": one key, then the other. Every other row is a CHORD, keys pressed
// together: "Ctrl + Alt + J" (review N9: with "then" between every key, Mod+Shift+H read as three presses).
const GO_TO = [
  { keys: ['g', 'o'], sequence: true, label: 'Today' },
  { keys: ['g', 'p'], sequence: true, label: 'Open book' },
  { keys: ['g', 'j'], sequence: true, label: 'Trade log' },
  { keys: ['g', 'a'], sequence: true, label: 'Calendar' },
  { keys: ['g', 'n'], sequence: true, label: 'Notebook' },
  { keys: ['g', 'y'], sequence: true, label: 'Insights' },
  { keys: ['g', 'k'], sequence: true, label: 'Compass' },
  { keys: ['g', 't'], sequence: true, label: 'Accounts' },
  { keys: ['g', 'c'], sequence: true, label: 'Community' },
]

// ⛔ The rest is built at RENDER, from lib/platform.js: a Mac member reads Cmd and Option (and Cmd+Option+F for replace: Ctrl+H
// deletes a character there), never a chord for somebody else's keyboard (wave-5 review N8).
const anywhere = () => [
  { keys: [modKeyLabel(), 'K'], label: 'Search, or jump to a note by its title' },
  { keys: ['Ctrl', 'Alt', 'J'], label: 'Save the chart under the pointer to your Notebook' },
  { keys: ['?'], label: 'Show these shortcuts' },
  { keys: ['Esc'], label: 'Close what is open' },
]

function writing() {
  const [mod, alt] = [modKeyLabel(), altKeyLabel()]
  return [
    { keys: [mod, 'F'], label: 'Find in the note' },
    { keys: replaceChordKeys(), label: 'Find and replace' },
    { keys: [mod, 'Shift', 'H'], label: 'Highlight what is selected' },
    { keys: [mod, alt, '1–6'], label: 'Make the line a heading of that level' },
    { keys: [mod, alt, 'L'], label: 'Choose the language, in a block of code' },
    // Inside a table Tab moves cell to cell (and adds a row at the last one), so the way OUT is the table's own bar.
    { keys: ['Tab'], label: 'Next cell, in a table' },
    { keys: [alt, 'F10'], label: 'The table’s own bar (Esc goes back to the cell)' },
  ]
}

const LISTS = [
  { keys: ['Shift', 'Click'], label: 'Select every note between the last one checked and this one' },
  { keys: ['Esc'], label: 'Clear the selection' },
]

// ⛔ ONE key per row: a row's keys are joined with "+", so the four arrows in one row would read as a chord of four.
function graph() {
  const { home, end } = homeEndKeys()
  return [
    { keys: ['Arrow keys'], label: 'The nearest note in that direction' },
    { keys: home, label: 'First note by title' },
    { keys: end, label: 'Last note by title' },
    { keys: ['Enter'], label: 'Open the selected note' },
    { keys: ['Esc'], label: 'Clear the selected note' },
  ]
}

const PAGES = [{ title: 'Go to', shortcuts: () => GO_TO }, { title: 'Anywhere', shortcuts: anywhere }]
const NOTES = [{ title: 'Writing a note', shortcuts: writing }, { title: 'A list of notes', shortcuts: () => LISTS }, { title: 'The graph of notes', shortcuts: graph }]

function Keys({ keys, sequence = false }) {
  return (
    <span className={styles.keys}>
      {keys.map((k, i) => (
        <span key={k}><kbd className={styles.key}>{k}</kbd>{i < keys.length - 1 && <> <span className={styles.between}>{sequence ? 'then' : '+'}</span> </>}</span>
      ))}
    </span>
  )
}

/** `page`: 'notebook' where the notes' keys are the ones that work, and stand first (lib/shortcutPage.js). */
export default function ShortcutCheatSheet({ open, onClose, page = null }) {
  const sections = page === 'notebook' ? [...NOTES, ...PAGES] : [...PAGES, ...NOTES]
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts" labelledByTitle maxWidth={460}>
      <div className={styles.body}>
        {sections.map(({ title, shortcuts }) => (
          <section key={title}>
            <h3 className={styles.title}>{title}</h3>
            <ul className={styles.list}>
              {shortcuts().map((s) => <li key={s.label} className={styles.row}><span>{s.label}</span><Keys keys={s.keys} sequence={s.sequence} /></li>)}
            </ul>
          </section>
        ))}
        <p className={styles.note}>A key by itself does nothing while you are typing.</p>
      </div>
    </Sheet>
  )
}
