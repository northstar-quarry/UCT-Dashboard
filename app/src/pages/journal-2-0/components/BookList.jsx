/**
 * A book as a list: a row each with the company's mark, what it is and what it has made. What is open (HoldingsList.jsx) and, on a
 * phone, what was closed (TradesTable.jsx). It works as the table does (BookTable.jsx): all its rows are one Tab stop, the arrows go
 * from row to row, and a letter goes to the next symbol that starts with it.
 *
 * ⛔ A row holds controls of its own (a note's chip, the menu), and nothing pressable may stand inside a link (review R4, I-3): what
 * opens the row COVERS it, as a sibling of what it says, and the controls stand above it. The cover is never painted, the row is: a
 * cover with a fill of its own hid the whole row under the pointer (2026-12-28).
 */
import CompanyLogo from '../../../components/CompanyLogo'
import { moneySigned, percent } from '../../../lib/journal-2-0'
import useGridRoving from '../lib/useGridRoving'
import { Signed } from './pageParts'
import l from './BookList.module.css'

/** `landing`: the page that shows this list puts the keyboard here when it opens (lib/routeFocus.jsx). */
export default function BookList({ label, landing = false, children }) {
  const { ref, onKeyDown, onFocus } = useGridRoving({ rowSelector: '[data-book-row]', typeahead: true })
  return (
    <ul ref={ref} className={l.rows} data-book="" data-grid-typeahead="" aria-label={label} onKeyDown={onKeyDown} onFocus={onFocus} {...(landing ? { tabIndex: -1, 'data-route-landing': '' } : null)}>
      {children}
    </ul>
  )
}

/**
 * sym       whose mark it wears
 * find      what a typed letter finds it by
 * cover     what pressing the row does: a link or a button with the class `l.cover`; null where a row opens nothing
 * name      what stands first, `chip` beside it, `under` on the line below
 * middle    drawn between the two sides where there is room for it
 * made      at the end of the first line: what it made, in dollars, `pct` as a fraction; `why`: there is no figure, for this reason
 * beneath   at the end of the second
 * menu      what can be done with it (RowMenu.jsx)
 * lit       the board's chart is showing it
 * opens     the stock whose chart is on the page it opens: asked for ahead of the click (lib/boardChart.js rowsAhead)
 */
export function BookRow({ sym, find, cover = null, name, chip = null, under, middle = null, made, pct = null, dp = 2, why, beneath = null, menu = null, lit = false, opens = null }) {
  return (
    <li className={l.row} data-book-row="" data-typeahead-label={find} data-on-chart={lit ? '' : undefined} data-opens-chart={opens || undefined}>
      {cover}
      <CompanyLogo sym={sym} size={28} tile />
      <div className={l.words}>
        <div className={l.line}>
          <span className={l.symbol} data-testid="holding-sym">{name}{chip && <span className={l.chip}>{chip}</span>}</span>
          <span className={l.made}>
            {made == null ? <span className={l.under} title={why}>—</span>
              : <Signed n={made}><span data-private>{moneySigned(made)}</span>{pct != null && <span className={l.pct}>{percent(pct, { dp, signed: true })}</span>}</Signed>}
          </span>
        </div>
        <div className={l.line}>
          <span className={l.under}>{under}</span>
          {beneath && <span className={l.beneath}>{beneath}</span>}
        </div>
        {middle && <div className={l.middle}>{middle}</div>}
      </div>
      {menu && <span className={l.menu}>{menu}</span>}
    </li>
  )
}
