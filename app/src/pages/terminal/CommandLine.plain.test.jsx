// The one box reading plain words: what it says before Enter, what Enter and a click run. The reader's own table: plainWords.test.js.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../../utils/jsonFetcher', () => ({ default: vi.fn(() => Promise.resolve({ results: [] })) }))
vi.mock('../../components/chart/soloPrime', () => ({ primeSoloCharts: vi.fn(), typedSoloCharts: vi.fn() }))
import CommandLine from './CommandLine'
import readPlain from './plainWords'
import { toolGroups } from './panels/toolsModel'

const groups = toolGroups({ auth: { loading: true } })
const plain = (t) => readPlain(t, { groups })
const setup = (props = {}) => {
  const onSubmit = vi.fn()
  render(<CommandLine onSubmit={onSubmit} plain={plain} history={[]} onHistory={vi.fn()} {...props} />)
  const box = screen.getByTestId('terminal-command')
  const type = (value) => { fireEvent.focus(box); fireEvent.change(box, { target: { value } }) }
  return { onSubmit, box, type, enter: () => fireEvent.keyDown(box, { key: 'Enter' }) }
}
afterEach(cleanup)

describe('the box in plain words', () => {
  it('says which tool Enter opens, then opens it', () => {
    const { onSubmit, type, enter } = setup()
    type('why is NVDA moving')
    expect(screen.getByTestId('terminal-echo').textContent).toContain('Enter opens: Why is it moving (NVDA)')
    enter()
    expect(onSubmit).toHaveBeenCalledWith('NVDA MOVE')
  })
  it('offers the assistant as the last row, and a question goes to it', () => {
    const { onSubmit, type, enter } = setup()
    type('why is NVDA moving')
    const rows = screen.getAllByRole('option')
    expect(rows[0].textContent).toContain('Why is it moving')
    fireEvent.mouseDown(rows.at(-1).querySelector('button'))
    expect(onSubmit).toHaveBeenLastCalledWith('ASK why is NVDA moving')
    type('is NVDA safe to hold into earnings')
    enter()
    expect(onSubmit).toHaveBeenLastCalledWith('ASK is NVDA safe to hold into earnings')
  })
  it('a highlighted row runs on Enter, as a click does', () => {
    const { onSubmit, box, type, enter } = setup()
    type('best stocks right now')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    enter()
    expect(onSubmit).toHaveBeenCalledWith(plain('best stocks right now').others[0].command)
  })
  it('asks for the stock when the tool needs one, and runs nothing', () => {
    const { onSubmit, box, type, enter } = setup()
    type('price target')
    expect(screen.getByTestId('terminal-echo').textContent).toMatch(/for which stock/)
    enter()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(box.value).toBe('price target')
  })
  it('a real command is sent exactly as typed', () => {
    const { onSubmit, type, enter } = setup()
    for (const line of ['NVDA', 'nvda gp w', 'CAL', 'NVDA GPX']) { type(line); enter(); expect(onSubmit).toHaveBeenLastCalledWith(line) }
  })
  it('CONTROL: without the reader the box is as it was', () => {
    const { onSubmit, type, enter } = setup({ plain: null })
    type('insider buying')
    enter()
    expect(onSubmit).toHaveBeenCalledWith('insider buying')
  })
})

describe('a request for UCT Agent', () => {
  it('is handed over once and never enters the history or the board', () => {
    const onDo = vi.fn()
    const onHistory = vi.fn()
    const { onSubmit, type, enter } = setup({ plain: (t) => readPlain(t, { groups, agent: true }), onDo, onHistory })
    type('build me a board for earnings week')
    expect(screen.getByTestId('terminal-echo').textContent).toContain('UCT Agent')
    enter()
    expect(onDo).toHaveBeenCalledWith('build me a board for earnings week')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onHistory).not.toHaveBeenCalled()
    type('build me a board for earnings week')
    fireEvent.mouseDown(screen.getAllByRole('option').at(-1).querySelector('button'))
    expect(onSubmit).toHaveBeenCalledWith('ASK build me a board for earnings week')
  })
})
