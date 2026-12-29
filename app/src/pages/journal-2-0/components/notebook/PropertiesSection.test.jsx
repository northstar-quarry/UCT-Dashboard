import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

let notePropsResult
let defsResult
const updateNoteSpy = vi.fn(() => Promise.resolve({}))
const createDefSpy = vi.fn(() => Promise.resolve({ id: 'new-def', name: 'New Prop', type: 'text' }))

vi.mock('../../hooks/useNoteProperties', () => ({ default: () => notePropsResult }))
vi.mock('../../hooks/useJ2PropertyDefs', () => ({
  default: () => ({ propertyDefs: defsResult, create: createDefSpy }),
}))

import PropertiesSection from './PropertiesSection'
import { choices, choose, chosen } from '../../lib/testing/card.testkit'

beforeEach(() => {
  updateNoteSpy.mockClear()
  createDefSpy.mockClear()
  notePropsResult = { properties: [], isLoading: false, refresh: vi.fn() }
  defsResult = []
})

describe('PropertiesSection', () => {
  it('renders nothing but a small "Add property" link when nothing is set', () => {
    notePropsResult = {
      properties: [
        { id: 'builtin:ticker', name: 'Ticker', type: 'text', source: 'financial_derived', value: null },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.getByText('Add property')).toBeTruthy()
    expect(screen.queryByText('Ticker')).toBeNull() // no permanent row for an unset property
  })

  it('renders nothing while loading', () => {
    notePropsResult = { properties: [], isLoading: true, refresh: vi.fn() }
    const { container } = render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a financial-derived property with a value as read-only text', () => {
    notePropsResult = {
      properties: [
        { id: 'builtin:ticker', name: 'Ticker', type: 'text', source: 'financial_derived', value: 'NVDA' },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.getByText('Ticker')).toBeTruthy()
    expect(screen.getByText('NVDA')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull() // never an editable input
  })

  it('a captured built-in renders its option label and offers no editor and no Add', () => {
    // builtin:regime_at_write (source "captured"): its stored value is the option ID ("amber"), and the
    // house word is the option LABEL ("Yellow"). It is never editable and never offered to add.
    const regime = {
      id: 'builtin:regime_at_write', name: 'Regime when written', type: 'select', source: 'captured',
      options: [{ id: 'green', label: 'Green' }, { id: 'amber', label: 'Yellow' }, { id: 'red', label: 'Red' }],
    }
    notePropsResult = { properties: [{ ...regime, value: 'amber' }], isLoading: false, refresh: vi.fn() }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.getByText('Regime when written')).toBeTruthy()
    expect(screen.getByText('Yellow')).toBeTruthy()
    expect(screen.queryByText('amber')).toBeNull()
    expect(screen.queryByRole('button', { name: /Regime when written/ })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    // Unset, it is not offered in the picker either.
    notePropsResult = { properties: [{ ...regime, value: null }], isLoading: false, refresh: vi.fn() }
    render(<PropertiesSection noteId="n2" updateNote={updateNoteSpy} />)
    fireEvent.click(screen.getAllByText('Add property').at(-1))
    expect(screen.queryByRole('button', { name: 'Regime when written' })).toBeNull()
  })

  it('a choice is a menu named for its property, and the choice reads at once as chosen', async () => {
    notePropsResult = {
      properties: [
        {
          id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'user_set',
          value: 'active', options: [{ id: 'active', label: 'Active' }, { id: 'closed', label: 'Closed' }],
        },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    let land
    updateNoteSpy.mockImplementationOnce(() => new Promise((r) => { land = r }))
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(choices('Thesis status')).toEqual(['Not set', 'Active', 'Closed'])
    choose('Thesis status', 'Closed')
    expect(updateNoteSpy).toHaveBeenCalledWith({ properties: { 'builtin:thesis_status': 'closed' } })
    expect(chosen('Thesis status')).toBe('Closed') // while the answer is still out
    await act(async () => { land({}) })
  })

  it('"Not set" clears the property', async () => {
    notePropsResult = {
      properties: [{
        id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'user_set',
        value: 'active', options: [{ id: 'active', label: 'Active' }],
      }],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    choose('Thesis status', 'Not set')
    await waitFor(() => expect(updateNoteSpy).toHaveBeenCalledWith({ properties: { 'builtin:thesis_status': null } }))
  })

  it('a choice the server refuses goes back to what it was, with a sentence', async () => {
    notePropsResult = {
      properties: [{
        id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'user_set',
        value: 'active', options: [{ id: 'active', label: 'Active' }, { id: 'closed', label: 'Closed' }],
      }],
      isLoading: false, refresh: vi.fn(),
    }
    updateNoteSpy.mockImplementationOnce(() => Promise.reject(new Error('[object Object]')))
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    choose('Thesis status', 'Closed')
    expect(await screen.findByText('That did not save. Try again.')).toBeInTheDocument()
    expect(chosen('Thesis status')).toBe('Active')
    expect(document.body).not.toHaveTextContent('object Object')
  })

  it('what the ticker already says stands in one line, each part named for who cannot see it', () => {
    notePropsResult = {
      properties: [
        { id: 'builtin:sector', name: 'Sector', type: 'text', source: 'financial_derived', value: 'Technology' },
        { id: 'builtin:industry', name: 'Industry', type: 'text', source: 'financial_derived', value: 'Semiconductors' },
        { id: 'builtin:theme', name: 'Theme', type: 'text', source: 'financial_derived', value: 'AI chips' },
        { id: 'p1', name: 'Conviction', type: 'text', source: 'user_set', value: 'High' },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('From the ticker')
    expect(rows[0]).toHaveTextContent('Sector: TechnologyIndustry: SemiconductorsTheme: AI chips')
    expect(rows[1]).toHaveTextContent('Conviction')
  })

  it('a web link can be opened, once it is one', () => {
    const link = (value) => ({
      properties: [{ id: 'u1', name: 'Filing', type: 'url', source: 'user_set', value }], isLoading: false, refresh: vi.fn(),
    })
    notePropsResult = link('https://www.sec.gov/x')
    const { rerender } = render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.getByRole('link', { name: 'Open Filing in a new tab' })).toHaveAttribute('href', 'https://www.sec.gov/x')
    notePropsResult = link('see my mail')
    rerender(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('a press outside closes the list of properties to add, and leaves the form of a new one alone', () => {
    notePropsResult = { properties: [], isLoading: false, refresh: vi.fn() }
    render(<><p>The note</p><PropertiesSection noteId="n1" updateNote={updateNoteSpy} /></>)
    fireEvent.click(screen.getByText('Add property'))
    fireEvent.pointerDown(screen.getByText('The note'))
    expect(screen.queryByRole('button', { name: 'New property' })).toBeNull()
    fireEvent.click(screen.getByText('Add property'))
    fireEvent.click(screen.getByRole('button', { name: 'New property' }))
    fireEvent.change(screen.getByPlaceholderText('Property name'), { target: { value: 'Conviction' } })
    fireEvent.pointerDown(screen.getByText('The note'))
    expect(screen.getByPlaceholderText('Property name')).toHaveValue('Conviction')
  })

  it('a property control is programmatically associated with its label, not just visually adjacent', () => {
    // A screen reader tabbing to the control must announce "Thesis status" --
    // not an unnamed control -- so every control carries its property's name,
    // not just DOM/visual proximity.
    notePropsResult = {
      properties: [
        {
          id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'user_set',
          value: 'active', options: [{ id: 'active', label: 'Active' }],
        },
        { id: 'p1', name: 'Conviction', type: 'text', source: 'user_set', value: 'High' },
        { id: 'p2', name: 'Shares', type: 'number', source: 'user_set', value: 40 },
        { id: 'p3', name: 'Reviewed', type: 'checkbox', source: 'user_set', value: true },
        { id: 'p4', name: 'Setups', type: 'multi_select', source: 'user_set', value: ['a'], options: [{ id: 'a', label: 'Flag' }] },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    expect(screen.getByRole('button', { name: 'Thesis status: Active' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Conviction' })).toHaveValue('High')
    expect(screen.getByRole('spinbutton', { name: 'Shares' })).toHaveValue(40)
    expect(screen.getByRole('checkbox', { name: 'Reviewed' })).toBeChecked()
    expect(screen.getByRole('group', { name: 'Setups' })).toHaveTextContent('Flag')
  })

  it('quick ticks in "Choose several" are all kept, and saved one after the other', async () => {
    const sent = []
    const update = vi.fn((patch) => new Promise((done, refuse) => sent.push({ value: patch.properties.p4, done, refuse })))
    const setups = (value) => { notePropsResult = { ...notePropsResult, properties: [{ id: 'p4', name: 'Setups', type: 'multi_select', source: 'user_set', value, options: ['Flag', 'VCP', 'Gap'].map((id) => ({ id, label: id })) }] } }
    const land = (i) => act(async () => { setups(sent[i].value); sent[i].done({}) })
    const ticked = () => screen.getAllByRole('checkbox').filter((b) => b.checked).map((b) => b.parentElement.textContent)
    const press = (name) => fireEvent.click(screen.getByRole('checkbox', { name }))
    setups(['Flag'])
    render(<PropertiesSection noteId="n-ticks" updateNote={update} />)
    press('VCP'); press('Gap')
    expect(ticked()).toEqual(['Flag', 'VCP', 'Gap'])
    expect(sent.map((s) => s.value)).toEqual([['Flag', 'VCP']])
    await land(0)
    expect(ticked()).toEqual(['Flag', 'VCP', 'Gap'])      // the answer to the first takes nothing of the second away
    press('Flag')
    expect(sent.map((s) => s.value).at(-1)).toEqual(['Flag', 'VCP', 'Gap'])
    await act(async () => sent[1].refuse(new Error('500')))      // what came after it holds that choice too
    expect(screen.queryByText('That did not save. Try again.')).toBeNull()
    await land(2)
    expect([ticked(), sent[2].value]).toEqual([['VCP', 'Gap'], ['VCP', 'Gap']])
    press('Gap')
    await act(async () => sent[3].refuse(new Error('500')))
    expect(ticked()).toEqual(['VCP', 'Gap'])
    expect(screen.getByText('That did not save. Try again.')).toBeInTheDocument()
  })

  it('a text property commits on blur, never on every keystroke', () => {
    notePropsResult = {
      properties: [
        { id: 'p1', name: 'Notes', type: 'text', source: 'user_set', value: '' },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    const input = screen.getByDisplayValue('')
    fireEvent.change(input, { target: { value: 'h' } })
    fireEvent.change(input, { target: { value: 'hi' } })
    expect(updateNoteSpy).not.toHaveBeenCalled() // still typing
    fireEvent.blur(input)
    expect(updateNoteSpy).toHaveBeenCalledWith({ properties: { p1: 'hi' } })
  })

  it('the picker offers not-yet-shown user_set properties and adding one reveals its row', () => {
    notePropsResult = {
      properties: [
        { id: 'p1', name: 'Confidence', type: 'text', source: 'user_set', value: null },
      ],
      isLoading: false, refresh: vi.fn(),
    }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    fireEvent.click(screen.getByText('Add property'))
    fireEvent.click(screen.getByText('Confidence'))
    expect(screen.getAllByText('Confidence').length).toBeGreaterThan(0) // now shown as a row
  })

  it('refetches derived properties when the note\'s own ticker changes underneath it', async () => {
    const refresh = vi.fn()
    notePropsResult = {
      properties: [
        { id: 'builtin:ticker', name: 'Ticker', type: 'text', source: 'financial_derived', value: 'NVDA' },
      ],
      isLoading: false, refresh,
    }
    const { rerender } = render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} ticker="NVDA" />)
    expect(refresh).not.toHaveBeenCalled() // no spurious refetch on first mount
    rerender(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} ticker="AMD" />)
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    rerender(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} ticker="AMD" />)
    expect(refresh).toHaveBeenCalledTimes(1) // no re-fire on an unrelated re-render
  })

  it('creating a brand-new property calls the defs hook, refreshes this note\'s own cache, and reveals it', async () => {
    const refresh = vi.fn()
    notePropsResult = { properties: [], isLoading: false, refresh }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    fireEvent.click(screen.getByText('Add property'))
    fireEvent.click(screen.getByText('New property'))
    fireEvent.change(screen.getByPlaceholderText('Property name'), { target: { value: 'Risk Level' } })
    fireEvent.click(screen.getByText('Create'))
    await waitFor(() => expect(createDefSpy).toHaveBeenCalledWith('Risk Level', 'text', undefined))
    // createDef only invalidates the property-defs list, not this note's OWN
    // resolved-properties cache -- without an explicit refresh here the new
    // property was server-created but stayed invisible until a full reload
    // (caught live via browser E2E).
    expect(refresh).toHaveBeenCalled()
  })

  it('creating a select property collects comma-separated option labels so it is usable immediately', async () => {
    notePropsResult = { properties: [], isLoading: false, refresh: vi.fn() }
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    fireEvent.click(screen.getByText('Add property'))
    fireEvent.click(screen.getByText('New property'))
    fireEvent.change(screen.getByPlaceholderText('Property name'), { target: { value: 'Conviction' } })
    choose('Property type', 'Choose one')
    fireEvent.change(screen.getByRole('textbox', { name: 'Property options, comma separated' }), {
      target: { value: 'Low, Medium, High' },
    })
    fireEvent.click(screen.getByText('Create'))
    await waitFor(() =>
      expect(createDefSpy).toHaveBeenCalledWith('Conviction', 'select', [
        { label: 'Low' }, { label: 'Medium' }, { label: 'High' },
      ]),
    )
  })
})

// F4 / A2R-07 (WCAG 2.4.3): lane 10E-2's keyboard walk -- Enter on "Add property" left focus on
// <body>. On a note with nothing set, opening the picker swaps the empty-state button for the
// list layout, and the focused button went with it. Walked with the keyboard.
describe('Add property keeps focus (F4, A2R-07)', () => {
  const STATUS = {
    id: 'builtin:thesis_status', name: 'Thesis status', type: 'select', source: 'user_set',
    value: null, options: [{ id: 'active', label: 'Active' }, { id: 'closed', label: 'Closed' }],
  }
  beforeEach(() => {
    notePropsResult = { properties: [STATUS], isLoading: false, refresh: vi.fn(() => Promise.resolve({})) }
  })

  it('Enter on the empty-state "Add property" opens the picker with focus on the toggle, which says it is open', async () => {
    const user = userEvent.setup()
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    screen.getByRole('button', { name: 'Add property' }).focus()
    await user.keyboard('{Enter}')
    const toggle = await screen.findByRole('button', { name: 'Add property', expanded: true })
    expect(document.activeElement).toBe(toggle)
    expect(screen.getByRole('button', { name: 'Thesis status' })).toBeInTheDocument()
  })

  it('picking a property puts focus on its control', async () => {
    const user = userEvent.setup()
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    screen.getByRole('button', { name: 'Add property' }).focus()
    await user.keyboard('{Enter}')
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New property' }))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thesis status' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thesis status: Not set' })))
  })

  it('Escape closes the picker and focus goes back to "Add property"', async () => {
    const user = userEvent.setup()
    render(<PropertiesSection noteId="n1" updateNote={updateNoteSpy} />)
    screen.getByRole('button', { name: 'Add property' }).focus()
    await user.keyboard('{Enter}')
    await user.tab()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Thesis status' })).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add property' }))
  })
})

