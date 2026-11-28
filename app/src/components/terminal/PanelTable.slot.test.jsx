// Polish pass 3: `usePanelTable({ slot })` (several tables in one panel, each kept under `t.<slot>`; moved here
// from PUBR's panel-local hook) and `usePanelColumns` (the Columns menu for the panels that sort on their own).
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { PanelViewContext } from './terminalPanel'
import { normalizeView } from './panelView'
import { PanelColumns, PanelTableHead, readTableSlot, tableSlotKey, usePanelColumns, usePanelTable, writeTableSlot } from './PanelTable'
import { usePanelSort, usePanelSortSlot } from './usePanelView'
import { ViewHost, savedView } from '../../pages/terminal/__tests__/panelViewHarness'
import { VIEW_MAX_STR } from './panelView'
import { expectNoAxeViolations } from '../../pages/journal-2-0/a11y/axeHarness'

afterEach(() => cleanup())

const COLS = [
  { key: 'sym', label: 'Symbol', sort: (r) => r.sym, type: 'text', required: true },
  { key: 'pct', label: '% Chg', sort: (r) => r.pct },
  { key: 'vol', label: 'Volume', sort: (r) => r.vol },
]
const ROWS = [{ sym: 'BBB', pct: 2, vol: 10 }, { sym: 'AAA', pct: 1, vol: 30 }, { sym: 'CCC', pct: 5, vol: 20 }]

function SlotTable({ slot, defaultSort = null, columns = COLS }) {
  const t = usePanelTable({ columns, slot, defaultSort })
  const rows = useMemo(() => t.apply(ROWS), [t.apply])
  return (
    <div>
      <PanelColumns table={t} testId={`${slot}-cols`} />
      <table aria-label={slot} data-testid={`${slot}-table`}>
        <PanelTableHead table={t} testId={slot} />
        <tbody>{rows.map((r) => <tr key={r.sym} data-testid={`${slot}-row`}><td>{r.sym}</td></tr>)}</tbody>
      </table>
    </div>
  )
}
const order = (slot) => screen.getAllByTestId(`${slot}-row`).map((r) => r.textContent).join(',')
const heads = (slot) => [...screen.getByTestId(`${slot}-table`).querySelectorAll('th')].map((h) => h.textContent.replace(/[▲▼]/g, ''))

describe('the slot text', () => {
  it("reads PUBR's polish-pass-2 texts exactly as before", () => {
    expect(writeTableSlot({ key: 'date', dir: 'asc' }, ['phase'])).toBe('date|asc;phase')
    expect(writeTableSlot(null, [])).toBe('')
    expect(writeTableSlot({ key: 'date', dir: 'asc' }, [])).toBe('date|asc')
    expect(readTableSlot('date|asc;phase')).toEqual({ sort: { key: 'date', dir: 'asc' }, hidden: ['phase'] })
    expect(readTableSlot(';enrollment')).toEqual({ sort: null, hidden: ['enrollment'] })
    expect(readTableSlot('date|sideways')).toEqual({ sort: null, hidden: [] })
    expect(tableSlotKey('trials')).toBe('t.trials')
  })
  it('writes only what differs from the defaults; a bare ";" is "hide nothing" on a table that hides one', () => {
    const d = { sort: { key: 'pct', dir: 'desc' }, hidden: ['vol'] }
    expect(writeTableSlot({ key: 'pct', dir: 'desc' }, ['vol'], d)).toBe('')
    expect(writeTableSlot({ key: 'pct', dir: 'asc' }, ['vol'], d)).toBe('pct|asc')
    expect(writeTableSlot({ key: 'pct', dir: 'desc' }, [], d)).toBe(';')
  })
  it('is bounded: never longer than the view keeps, hidden keys cut from the end', () => {
    const many = Array.from({ length: 30 }, (_, i) => `column${String(i).padStart(2, '0')}`)
    const text = writeTableSlot({ key: 'pct', dir: 'desc' }, many)
    expect(text.length).toBeLessThanOrEqual(VIEW_MAX_STR)
    expect(text.startsWith('pct|desc;column00,column01')).toBe(true)
  })
})

describe('usePanelTable({ slot })', () => {
  it("a PUBR view saved before the move reads back the same: sort, hidden column, the other table untouched", () => {
    const saved = savedView({ filters: { 't.a': 'pct|desc;vol' } })
    render(<ViewHost saved={saved}><SlotTable slot="a" /><SlotTable slot="b" /></ViewHost>)
    expect(order('a')).toBe('CCC,BBB,AAA')
    expect(heads('a')).toEqual(['Symbol', '% Chg'])
    expect(order('b')).toBe('BBB,AAA,CCC')
    expect(heads('b')).toEqual(['Symbol', '% Chg', 'Volume'])
  })
  it('two tables keep their own sort and columns; a remount reads both; Reset clears only its own', () => {
    const saved = savedView()
    const first = render(<ViewHost saved={saved}><SlotTable slot="a" /><SlotTable slot="b" /></ViewHost>)
    fireEvent.click(screen.getByTestId('a-sort-sym'))
    fireEvent.click(screen.getByTestId('b-cols'))
    fireEvent.click(screen.getByTestId('b-cols-col-vol'))
    expect(saved.view).toEqual({ filters: { 't.a': 'sym|asc', 't.b': ';vol' } })
    first.unmount()
    render(<ViewHost saved={saved}><SlotTable slot="a" /><SlotTable slot="b" /></ViewHost>)
    expect(order('a')).toBe('AAA,BBB,CCC')
    expect(heads('b')).toEqual(['Symbol', '% Chg'])
    fireEvent.click(screen.getByTestId('b-cols'))
    fireEvent.click(screen.getByTestId('b-cols-reset'))
    expect(saved.view).toEqual({ filters: { 't.a': 'sym|asc' } })
  })
  it('a default sort is its order and stores nothing; turning it round stores the turn', () => {
    const saved = savedView()
    render(<ViewHost saved={saved}><SlotTable slot="a" defaultSort={{ key: 'pct', dir: 'desc' }} /></ViewHost>)
    expect(order('a')).toBe('CCC,BBB,AAA')
    expect(saved.view).toBeNull()
    fireEvent.click(screen.getByTestId('a-sort-pct'))
    expect(saved.view).toEqual({ filters: { 't.a': 'pct|asc' } })
    fireEvent.click(screen.getByTestId('a-sort-pct'))
    expect(saved.view).toBeNull()
  })
  it('without a slot it still keeps the view of its own (unchanged)', () => {
    const saved = savedView()
    function Plain() {
      const t = usePanelTable({ columns: COLS })
      return <table aria-label="plain"><PanelTableHead table={t} testId="p" /></table>
    }
    render(<ViewHost saved={saved}><Plain /></ViewHost>)
    fireEvent.click(screen.getByTestId('p-sort-pct'))
    expect(saved.view).toEqual({ sort: { key: 'pct', dir: 'desc' } })
  })
})

// A panel with its own header and sort (usePanelSort) adding the Columns menu.
const OWN = [{ key: 'sym', label: 'Symbol', required: true }, { key: 'pct', label: '% Chg' }, { key: 'vol', label: 'Volume', phoneHide: true }]
function OwnSort({ slotSort = false, colSlot = null }) {
  const def = { key: 'pct', dir: 'desc' }
  const viewSort = usePanelSort(def)
  const slotted = usePanelSortSlot('x', def)
  const [sort, setSort] = slotSort ? slotted : viewSort
  const cols = usePanelColumns({ columns: OWN, sortIn: slotSort ? { slot: 'x' } : 'view', sortIsDefault: sort.key === def.key && sort.dir === def.dir, slot: colSlot })
  return (
    <div>
      <PanelColumns table={cols} testId="own-cols" />
      <button type="button" onClick={() => setSort({ key: 'vol', dir: 'asc' })}>sort vol</button>
      <table aria-label="own" data-testid="own-table">
        <thead><tr>{cols.visible.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr></thead>
        <tbody><tr>{cols.shows('sym') && <td>a</td>}{cols.shows('pct') && <td>1</td>}{cols.shows('vol') && <td>2</td>}</tr></tbody>
      </table>
    </div>
  )
}
// The shell's wire re-renders every hook in the panel with the record as it stands (the test harness's ViewHost
// does not), so the hooks of one panel see each other's writes here as they do on a board.
function LiveHost({ saved, children }) {
  const [view, setV] = useState(saved.view)
  const value = useMemo(() => ({
    view,
    setView: (v) => { saved.view = normalizeView(v) || null; saved.writes += 1; setV(saved.view) },
    get: () => saved.view,
  }), [view, saved])
  return <PanelViewContext.Provider value={value}>{children}</PanelViewContext.Provider>
}
const ownHeads = () => [...screen.getByTestId('own-table').querySelectorAll('th')].map((h) => h.textContent)

describe('usePanelColumns (a panel that sorts on its own)', () => {
  it('hides a column in the view, keeps it over a remount, never hides the required one', async () => {
    const saved = savedView()
    const first = render(<ViewHost saved={saved}><OwnSort /></ViewHost>)
    fireEvent.click(screen.getByTestId('own-cols'))
    expect(screen.getByTestId('own-cols-col-sym').disabled).toBe(true)
    fireEvent.click(screen.getByTestId('own-cols-col-vol'))
    expect(ownHeads()).toEqual(['Symbol', '% Chg'])
    expect(saved.view).toEqual({ cols: { hidden: ['vol'] } })
    await expectNoAxeViolations(first.container)
    first.unmount()
    render(<ViewHost saved={saved}><OwnSort /></ViewHost>)
    expect(ownHeads()).toEqual(['Symbol', '% Chg'])
  })
  it('Reset puts the columns AND the panel sort back in one write', () => {
    const saved = savedView()
    render(<LiveHost saved={saved}><OwnSort /></LiveHost>)
    fireEvent.click(screen.getByRole('button', { name: 'sort vol' }))
    fireEvent.click(screen.getByTestId('own-cols'))
    expect(screen.getByTestId('own-cols').textContent).toContain('changed')
    fireEvent.click(screen.getByTestId('own-cols-col-vol'))
    expect(saved.view).toEqual({ sort: { key: 'vol', dir: 'asc' }, cols: { hidden: ['vol'] } })
    const writes = saved.writes
    fireEvent.click(screen.getByTestId('own-cols-reset'))
    expect(saved.view).toBeNull()
    expect(saved.writes).toBe(writes + 1)
    expect(screen.getByTestId('own-cols-reset').disabled).toBe(true)
  })
  it('a sort kept in a slot and columns kept in a slot reset together', () => {
    const saved = savedView()
    render(<LiveHost saved={saved}><OwnSort slotSort colSlot="members" /></LiveHost>)
    fireEvent.click(screen.getByRole('button', { name: 'sort vol' }))
    fireEvent.click(screen.getByTestId('own-cols'))
    fireEvent.click(screen.getByTestId('own-cols-col-pct'))
    expect(saved.view).toEqual({ filters: { 's.x': 'vol|asc', 'c.members': 'pct' } })
    fireEvent.click(screen.getByTestId('own-cols-reset'))
    expect(saved.view).toBeNull()
  })
  it('with the sort outside the view the button says "Reset columns"', () => {
    function NoSort() {
      const cols = usePanelColumns({ columns: OWN })
      return <PanelColumns table={cols} testId="ns" />
    }
    render(<ViewHost saved={savedView()}><NoSort /></ViewHost>)
    fireEvent.click(screen.getByTestId('ns'))
    expect(screen.getByTestId('ns-reset').textContent).toBe('Reset columns')
  })
})
