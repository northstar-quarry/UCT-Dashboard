// A row of today's table as it is drawn: a stored answer in its filter's words, the whole of a long one on hover.
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { describeColumns } from '../../focus/tableColumns'
import { TableRow } from '../TableRows'

test('no code reaches a cell of the table', () => {
  const set = (key, column, op, ...pairs) => ({ key, label: key, type: 'enum', column, presets: pairs.map(([value, label]) => ({ label, op, value })) })
  const meta = { filters: [set('ma_stack', 'ma_stack', 'eq', ['full-bull', 'Full bull']), set('rs_line_trend', 'rs_line_trend', 'eq', ['up', 'Rising']),
    set('pattern_engine_id', 'pattern_engine_ids', 'contains', [',liquid_leader_filter,', 'Liquid Leader Filter'], [',pennant,', 'Pennant']), { key: 'adr_pct', label: 'ADR %', type: 'range', column: 'adr_pct' }] }
  const row = { ticker: 'NVDA', ma_stack: 'full-bull', rs_line_trend: null, pattern_engine_ids: ',liquid_leader_filter,pennant,', adr_pct: 3.2 }
  render(<TableRow idBase="t" r={row} i={0} sel={false} price={10} chg={1} onSelect={() => {}} columns={describeColumns(['ma_stack', 'rs_line_trend', 'pattern_engine_ids', 'adr_pct'], meta)} />)
  const cells = screen.getAllByRole('gridcell')
  expect(cells.slice(0, 3).map(c => c.textContent)).toEqual(['Full bull', '—', 'Liquid Leader Filter, Pennant'])
  expect(cells[2].getAttribute('title')).toBe('Liquid Leader Filter, Pennant')
  expect(cells[3].textContent).toMatch(/^3\.2/)
})
