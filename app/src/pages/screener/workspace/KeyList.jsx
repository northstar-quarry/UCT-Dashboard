// Every key a Screener board answers, in one list (useHelp.jsx opens it). A row here is a promise: a key named here is
// one its widget handles, and __tests__/helpPages.test.jsx presses each of them.
import styles from '../focus/FocusMenus.module.css'
import css from './Workspace.module.css'
import { DAYS, GROUPS, HEAT, PLOT, SPREAD, typeName } from './widgetTypes'

const GROUPED = [
  ['A list', [
    [[['↑'], ['↓']], 'Move through it. Every widget of its color follows', [['k'], ['j']]],
    [[['Space']], 'The next stock'],
    [[['Shift', 'F10']], 'Open the stock’s menu, as a right-click does'],
    [[['Enter']], 'Open the stock on the Charts page'],
    [[['W']], 'Add the stock to your watchlist'],
    [[['Shift', 'F']], 'Flag the stock, or take the flag off'],
    [[['/']], 'Open the filters'],
  ]],
  ['A table’s column', [
    [[['Enter']], 'Sort by it'],
    [[['Alt', '←'], ['Alt', '→']], 'Move it'],
  ]],
  [`${[GROUPS, SPREAD, PLOT, HEAT].map(typeName).join(', ')} and ${typeName(DAYS)}`, [
    [[['←'], ['→']], 'Step through what is drawn'],
    [[['Enter']], 'Use the one you are on'],
  ]],
  ['The board', [
    [[['↑'], ['↓'], ['Space']], 'On a chart: step through the list it follows'],
    [[['←'], ['→']], 'On a board’s tab: the board beside it'],
    [[['←'], ['→'], ['↑'], ['↓']], 'On a widget’s move button, which Tab reaches: move the widget'],
    [[['Shift', '→']], 'On the same button: resize it, with any arrow key'],
  ]],
  ['Anywhere', [
    [[['?']], 'Show this list'],
    [[['Esc']], 'Close a menu, a window or this list'],
  ]],
]

const Keys = ({ of }) => of.map(together => (
  <span key={together.join()} className={css.keys}>{together.map(k => <kbd key={k} className={styles.kbd}>{k}</kbd>)}</span>
))

export default function KeyList() {
  return (
    <>
      {GROUPED.map(([title, rows]) => (
        <section key={title} aria-label={title} className={css.keyGroup}>
          <h3>{title}</h3>
          <dl className={styles.keys}>
            {rows.map(([keys, does, also]) => (
              <div key={does} className={styles.keyRow}>
                <dt><Keys of={keys} />{also && <span className={styles.keysOr}>or <Keys of={also} /></span>}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className={styles.keysNote}>Keys go to what you last clicked. A chart has a longer list of its own: click the chart, then press ?</p>
    </>
  )
}
