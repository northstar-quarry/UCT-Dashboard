/**
 * A table of the member's own book: what is open (PositionsTable) or what was closed (TradesTable). One table for both, so a
 * heading, a figure and a row look and behave alike whichever of the two a card shows. What a cell says is the caller's.
 *
 *   - It never scrolls sideways: a card shows the columns it has room for (the caller's useFitColumns, lib/fitColumns.js), so
 *     nothing has to be pinned over anything else. What the row is about (its symbol) always stands first.
 *   - The headings stay in sight while the card scrolls. A heading sorts the whole book, not only the rows drawn so far.
 *   - All the rows are ONE Tab stop (lib/useGridRoving.js): Up and Down go from row to row, Left and Right through what a row
 *     holds, and a letter goes to the next symbol that starts with it.
 *   - A press on a row is `onRow`; on something with a use of its own (a link, a button) it is that thing's.
 *
 * list      the rows, sorted (lib/useBookRows.js)
 * columns   the ones to draw, in the member's order: { key, label, align, tooltip }
 * cell      (key, row) => what it says
 * masked    the keys privacy mode hides
 * rowProps  (row) => attributes for its <tr>
 * end       (row) => the row's own menu, in a narrow last column (RowMenu.jsx)
 * landing   the page that shows this table puts the keyboard here when it opens (lib/routeFocus.jsx)
 */
import { ariaSortFor, sortCaretFor } from '../../../lib/presentation/dataGrid'
import useGridRoving from '../lib/useGridRoving'
import b from './BookTable.module.css'

const OWN_USE = 'a, button, input, select, textarea, label'

export default function BookTable({ label, list, columns: chosen, cell, masked, rowProps = null, onRow = null, end = null, landing = false, boxRef = null, ahead = null }) {
  const { sort, drawn, more, requestSort } = list
  const { ref, onKeyDown, onFocus } = useGridRoving({ rowSelector: '[data-book-row]', typeahead: true })
  const columns = [...chosen.filter((c) => c.nonHideable), ...chosen.filter((c) => !c.nonHideable)]
  const press = (e, row) => {
    // What a row opens (its menu, a note's preview) is drawn elsewhere on the page and still reports its presses here.
    if (!e.currentTarget.contains(e.target) || e.target.closest(OWN_USE)) return
    if (window.getSelection?.()?.toString()) return      // the end of selecting text
    onRow(row)
  }
  return (
    <div className={b.box} ref={boxRef}>
      {ahead}
      <table className={b.table} data-book="" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" title={c.tooltip} aria-sort={ariaSortFor(sort, c.key)} data-right={c.align === 'right' ? '' : undefined} data-sorted={sort.key === c.key ? '' : undefined}>
                <button type="button" onClick={() => requestSort(c.key)}>{c.label}<span className={b.arrow} aria-hidden="true">{sortCaretFor(sort, c.key)}</span></button>
              </th>
            ))}
            {end && <th scope="col" className={b.end}><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody ref={ref} onKeyDown={onKeyDown} onFocus={onFocus} aria-label={label} data-grid-typeahead="" {...(landing ? { tabIndex: -1, 'data-route-landing': '' } : null)}>
          {drawn.map((row) => (
            <tr key={row.id} data-book-row="" data-opens={onRow ? '' : undefined} onClick={onRow ? (e) => press(e, row) : undefined} {...rowProps?.(row)}>
              {columns.map((c) => (
                <td key={c.key} data-right={c.align === 'right' ? '' : undefined}>{masked.has(c.key) ? <span data-private>{cell(c.key, row)}</span> : cell(c.key, row)}</td>
              ))}
              {end && <td className={b.end}>{end(row)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {more && <MoreRows key={more.upTo} {...more} />}
    </div>
  )
}

/** The end of a list that has more: it adds the next rows by itself when it comes into sight. The button is for a keyboard, and for a
 *  browser that cannot tell. A new one stands under every new hundred, so each of them is watched from the start. */
export function MoreRows({ end, add }) {
  return <button type="button" ref={end} className={b.more} onClick={add}>Show more</button>
}
