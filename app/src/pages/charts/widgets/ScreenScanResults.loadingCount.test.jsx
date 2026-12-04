// (2026-12-04, the owner's board after a load) THE SCANNER'S FOOTER WHILE THE SCAN STILL RUNS. It said "0 stocks" for
// ~20 s, which reads as "nothing matched". Until the scan answers it says it is running (or that it failed).
//   L1 no answer yet: "Running the scan…", never "0 stocks"
//   L2 a failed run: "Scan failed"
//   L3 an answer: its count
// Mutation proof: the footer back to `{symbols.length} stocks` -> L1, L2 red.
import { render, screen } from '@testing-library/react'
import { vi, test, expect, beforeEach } from 'vitest'

const swr = vi.hoisted(() => ({ value: { data: undefined, error: undefined, mutate: () => {}, isValidating: true } }))
vi.mock('../../../hooks/useMobileSWR', () => ({ default: () => swr.value }))
vi.mock('../../Watchlists', () => ({ default: ({ scanFooter }) => <div data-testid="host">{scanFooter}</div> }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({}) }))

const { default: ScreenScanResults } = await import('./ScreenScanResults')
const spec = { filters: [{ key: 'price', op: '>', value: 5 }] }
const mount = () => render(<ScreenScanResults scanKey="s1" scanName="Scan" spec={spec} metaByKey={{}} color="A" />)

beforeEach(() => { swr.value = { data: undefined, error: undefined, mutate: () => {}, isValidating: true } })

test('L1 no answer yet: the scan is running, not "0 stocks"', () => {
  mount()
  expect(screen.getByTestId('host').textContent).toContain('Running the scan')
  expect(screen.getByTestId('host').textContent).not.toMatch(/\b0 stocks\b/)
})

test('L2 a failed run says so', () => {
  swr.value = { data: undefined, error: new Error('x'), mutate: () => {}, isValidating: false }
  mount()
  expect(screen.getByTestId('host').textContent).toContain('Scan failed')
})

test('L3 an answer shows its count', () => {
  swr.value = { data: { rows: [{ ticker: 'AAA' }, { ticker: 'BBB' }], total: 2 }, error: undefined, mutate: () => {}, isValidating: false }
  mount()
  expect(screen.getByTestId('host').textContent).toMatch(/2 stocks/)
})
