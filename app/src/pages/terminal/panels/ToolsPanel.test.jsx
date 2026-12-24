// TOOLS: every registered tool is on the page once, in plain words, and a tool about one stock opens for the stock named.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
let auth
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => auth }))
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { PanelListContext } from '../../../components/terminal'
import { FUNCTIONS, isCode } from '../functions'
import { LEFT_OFF, PLACED_CODES, matchTools, toolGroups } from './toolsModel'
import ToolsPanel from './ToolsPanel'

let open
beforeEach(() => { open = vi.fn(); auth = { loading: true } })
afterEach(cleanup)
const show = () => render(<PanelListContext.Provider value={{ open }}><ToolsPanel /></PanelListContext.Provider>)

it('every function has a home and plain words, once, and nothing here is not a function', () => {
  expect(PLACED_CODES.filter((c) => !isCode(c))).toEqual([])
  expect(PLACED_CODES.filter((c, i) => PLACED_CODES.indexOf(c) !== i)).toEqual([])
  expect(FUNCTIONS.map((f) => f.code).filter((c) => !PLACED_CODES.includes(c) && !LEFT_OFF.includes(c)), 'give each a group and a plain name in toolsModel.js').toEqual([])
})

it('a function nobody placed still shows, and one this account cannot open does not', () => {
  const functions = [{ code: 'NEWC', label: 'Something new', market: { panel: 'X' } }, { code: 'LOCK', label: 'Locked', market: { panel: 'Y', flag: 'someFlag' } }]
  expect(toolGroups({ auth: {}, functions }).map((g) => [g.group, g.tools.map((t) => t.code)])).toEqual([['Everything else', ['NEWC']]])
})

it('search reads names, codes, keywords and groups, every word', () => {
  const codes = (q) => matchTools(toolGroups({ auth: { loading: true } }), q).flatMap((g) => g.tools.map((t) => t.code))
  expect(codes('short interest')).toContain('SHRTS')
  expect(codes('economy inflation')).toContain('ECON')
  expect(codes('grade')).toContain('GRADE')
  expect(codes('zzzzqq')).toEqual([])
  expect(codes('')).not.toContain('WHO')
})

it('opens a market tool as it is and a stock tool for the stock typed', async () => {
  const { container } = show()
  fireEvent.click(screen.getByTestId('terminal-tools-open-SCTR'))
  fireEvent.change(screen.getByTestId('terminal-tools-stock'), { target: { value: 'tsla' } })
  fireEvent.click(screen.getByTestId('terminal-tools-open-GRADE'))
  expect(open.mock.calls).toEqual([['SCTR'], ['TSLA GRADE']])
  fireEvent.change(screen.getByTestId('terminal-tools-stock'), { target: { value: '??' } })
  expect(screen.getByTestId('terminal-tools-open-GRADE').disabled).toBe(true)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzzzqq' } })
  expect(screen.getByText(/No tool matches/)).toBeTruthy()
  await expectNoAxeViolations(container)
})
