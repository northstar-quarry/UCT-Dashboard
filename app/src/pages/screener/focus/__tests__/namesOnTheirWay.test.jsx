// What the page says while the filters' names are on their way, and when they cannot be had (2026-12-28: after a restart
// they took up to 30 s, and the Screener read "sma200_rising", "price ≥ 10" and an empty Filters drawer meanwhile).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useRef } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../useDescribe', () => ({ default: () => ({ available: false, busy: false, error: null, run: vi.fn() }) }))
import { bareDef, bareName } from '../bareDef'
import { focusChipLabel } from '../plainWords'
import { fmtValue, namingOf, whyItsHere } from '../whyItsHere'
import { chipLabel, codeWords, valueWord } from '../../chipLabel'
import { labelOf, wordOf } from '../../workspace/analysis/fields'
import WhyStrip from '../WhyStrip'
import DetailsCard from '../board/DetailsCard'
import FiltersDrawer from '../FiltersDrawer'
import ColumnChooser from '../../workspace/ColumnChooser'
import { buildScreenerCapture, screenerCriteria } from '../../shell/notebookCapture'
import { filterPieces } from '../drawerFilters'
import { describeEmptying } from '../emptyUndo'
import { emptyReason } from '../emptyReason'
import { evaluateRules } from '../whyNot'
import { planParts } from '../../workspace/createPlan'
import FilterChips from '../../FilterChips'

// The server's own list of filters, recorded for UCT Agent's tests: key, type and unit of every one.
const HERE = path.dirname(fileURLToPath(import.meta.url))
const { fields: REGISTRY } = JSON.parse(readFileSync(path.join(HERE, '../../../../agent/__fixtures__/program/scores/screener-fields.json'), 'utf8'))
const KEY = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/ // sma200_rising
const RULES = { price: { op: 'gte', min: 10 }, sma200_rising: { op: 'eq', value: 1 }, market_cap: { op: 'gte', min: 300000000 }, base_structure: { op: 'eq', value: 'flat_base' } }

describe('the page\'s own name for a filter', () => {
  test('every filter the server has can be named without its key', () => {
    expect(REGISTRY.length).toBeGreaterThan(300)
    expect(REGISTRY.map(f => bareName(f.key)).filter(n => !n || KEY.test(n))).toEqual([])
    expect(REGISTRY.map(f => f.key).filter(k => bareName(k) === k)).toEqual([])
  })
  test('nor does a rule that compares two of them', () => {
    const said = REGISTRY.map(f => focusChipLabel(bareDef('price'), { op: 'gt_col', other: f.key }))
    expect(said.filter(l => !l.startsWith('Price above ') || KEY.test(l))).toEqual([])
  })
  test('and with its unit: every rule about money says $', () => {
    const money = REGISTRY.filter(f => f.unit === '$').map(f => f.key)
    expect(money.length).toBeGreaterThan(8)
    expect(money.filter(k => bareDef(k).unit !== '$')).toEqual([])
    expect(focusChipLabel(bareDef('price'), RULES.price)).toBe('Price: ≥ $10')
  })
  test('a unit it gives is the server\'s own', () => {
    const wrong = REGISTRY.filter(f => f.type === 'range' && f.unit && bareDef(f.key).unit && bareDef(f.key).unit !== f.unit).map(f => `${f.key}: ${bareDef(f.key).unit} for ${f.unit}`)
    expect(wrong).toEqual([])
    expect(REGISTRY.filter(f => f.type === 'range' && bareDef(f.key).unit === f.unit && f.unit).length).toBeGreaterThan(60)
  })
  test('a yes or no rule reads as one, and a key nobody knows as words', () => {
    expect(bareDef('sma200_rising').type).toBe('bool')
    expect(focusChipLabel(bareDef('sma200_rising'), { op: 'eq', value: 1 })).not.toMatch(/ 1|true|_/)
    expect(chipLabel(bareDef('sma200_rising'), { op: 'eq', value: 0 })).toMatch(/: No$/)
    expect(bareName('some_new_thing')).toBe('Some new thing')
    expect(bareName(undefined)).toBe('')
  })
  test('what goes to the notebook meanwhile has no key in it either', () => {
    const said = screenerCriteria(undefined, RULES)
    expect(said).toHaveLength(1 + Object.keys(RULES).length)
    expect(said.filter(s => KEY.test(s))).toEqual([])
    expect(said).toContain('Base structure: Flat base')
  })
})

describe('a rule or a column the registry has no words for, wherever it is said', () => {
  const NEW = 'some_new_thing', rule = { op: 'gte', min: 5 }, compared = { op: 'gt_col', other: 'one_more_thing' } // no plain name, no column
  test.each([
    ['a filter\'s pill', () => filterPieces(NEW, rule, undefined).map(p => p.label)],
    ['a rule that compares two', () => filterPieces(NEW, compared, undefined).map(p => p.label)],
    ['the change that emptied the list', () => [describeEmptying({ prevSpec: { filters: {} }, prevTotal: 5, nextSpec: { filters: { [NEW]: rule } }, nextTotal: 0 }).label]],
    ['why a list is empty', () => emptyReason({ spec: { filters: [{ key: NEW, ...rule }] }, meta: { filters: [{ key: NEW, type: 'range' }] }, presence: { [NEW]: 0 } }).labels],
    ['why it\'s here', () => whyItsHere({ filters: { [NEW]: rule, other_new_thing: compared }, row: { [NEW]: 7 } }).items.map(i => i.label)],
    ['why it isn\'t', () => evaluateRules({ filters: { [NEW]: rule, other_new_thing: compared }, row: { [NEW]: 7 } }).items.map(i => i.label)],
    ['a plan, and what it is ordered by', () => planParts({ kind: 'screen', spec: { filters: [{ key: NEW, ...rule }], sort: { key: 'one_more_thing', dir: 'desc' } } }, undefined).map(p => p.text)],
    ['a note', () => { const c = buildScreenerCapture({ total: 1, filters: { [NEW]: rule }, visibleColumns: ['ticker', NEW] }); return [...c.criteria.slice(1), c.columns[1].label] }],
    ['a widget\'s field', () => [labelOf({ key: NEW })]],
    ['the other list\'s pills', () => { const { container } = render(<FilterChips meta={{ filters: [] }} activeFilters={{ [NEW]: rule }} onRemove={vi.fn()} onClear={vi.fn()} />); return [container.textContent, screen.getByRole('button', { name: /^Remove/ }).getAttribute('aria-label')] }],
  ])('%s', (_, say) => {
    const said = say()
    expect(said.length).toBeGreaterThan(0)
    expect(said.filter(l => !/(some|one more|other) (new )?thing/i.test(l) || KEY.test(l))).toEqual([])
  })
})

describe('a stored value nothing offers a name for', () => {
  test('a code reads as words, and anything else is itself', () => {
    expect(['flat_base', ',flat_base,', ',hammer,', 'bullish-engulfing', 'at_pivot'].map(codeWords)).toEqual(['Flat base', 'Flat base', 'Hammer', 'Bullish engulfing', 'At pivot'])
    expect(['Technology', 'Software - Application', 'A+', 'uct', 80, '2026-12-28', 'ETF', ''].map(codeWords)).toEqual(['Technology', 'Software - Application', 'A+', 'uct', '80', '2026-12-28', 'ETF', ''])
  })
  test('the server\'s own word for it always comes first', () => {
    const candle = { key: 'candle_type', label: 'Candle', presets: [{ label: 'Any' }, { label: 'Bullish Engulfing', op: 'contains', value: ',bullish-engulfing,' }] }
    expect(valueWord(candle, ',bullish-engulfing,')).toBe('Bullish Engulfing')
    expect(wordOf(candle, 'bullish-engulfing')).toBe('Bullish Engulfing') // a widget's cell holds it bare
    expect(wordOf(candle, 'dark-cloud')).toBe('Dark cloud')
    expect(chipLabel(candle, { op: 'contains', value: ',dark-cloud,' })).toBe('Candle: Dark cloud')
  })
  test('a multiple is said with its sign, beside its rule and in it', () => {
    const def = { key: 'vol_ratio', label: 'Volume vs avg', type: 'range', unit: '×', presets: [] }
    expect(fmtValue(def, 1.8)).toBe('1.8×')
    expect(chipLabel(def, { op: 'gte', min: 1.5 })).toBe('Volume vs avg: ≥ 1.5×')
    expect([...new Set(REGISTRY.map(f => f.unit))]).not.toContain('x') // one sign for it in the whole registry
  })
})

describe('why it\'s here', () => {
  const row = { ticker: 'MU', company: 'Micron', price: 956, sma200_rising: 1, market_cap: 1e12, base_structure: 'flat_base', base_render: 'Flat Base' }
  const card = why => <DetailsCard row={row} why={why} onOpenFilters={vi.fn()} onFlag={vi.fn()} onWatch={vi.fn()} isFlagged={false} structures={{}} />

  test('lines are kept for the reasons, as many as the screen has rules and never more than four', () => {
    expect(namingOf(2).naming).toBe(2)
    expect(namingOf(9).naming).toBe(4)
    render(card(namingOf(3)))
    const list = screen.getByRole('list')
    expect(list).toHaveAttribute('aria-busy', 'true')
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(['Loading the reasons'])
    expect(list.querySelectorAll('li[aria-hidden="true"]')).toHaveLength(3)
    expect(list.textContent).not.toMatch(/✓|○|all/)
  })
  test('how many there are is known already: "Show all" does not come later and move the card', () => {
    const { unmount } = render(card(namingOf(9)))
    expect(screen.getByRole('button', { name: 'Show all 9 filters' })).toBeInTheDocument()
    unmount()
    render(card(namingOf(4)))
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })
  test('a screen with no rules keeps none', () => {
    render(card(namingOf(0)))
    expect(screen.queryByRole('list')).toBeNull()
  })
  test('under a chart it is the same, on its one line', () => {
    const { rerender, container } = render(<WhyStrip {...namingOf(3)} />)
    expect(screen.getByRole('status')).toHaveTextContent('Why it\'s hereLoading')
    expect(container.querySelectorAll('[aria-hidden="true"] > *')).toHaveLength(3)
    rerender(<WhyStrip {...namingOf(0)} />)
    expect(container).toBeEmptyDOMElement()
  })
  test('without the names the rules are still said in words, with their dollar signs', () => {
    const why = whyItsHere({ filters: RULES, metaFilters: undefined, row })
    expect(why.items.map(i => i.label).filter(l => KEY.test(l))).toEqual([])
    expect(why.items.find(i => /^Price/.test(i.label))).toMatchObject({ kind: 'check', label: 'Price ≥ $10', value: '$956' })
  })
})

describe('the Filters drawer', () => {
  const meta = { filters: [{ key: 'price', label: 'Price', type: 'range', unit: '$', category: 'price', presets: [{ label: 'Any' }] }], categories: [{ key: 'price', label: 'Price' }] }
  const props = { open: true, onClose: vi.fn(), filters: RULES, logic: null, onSetFilter: vi.fn(), onClear: vi.fn(), onSetLogic: vi.fn(), count: 214, countLoading: false, onRetry: vi.fn() }
  beforeEach(() => vi.clearAllMocks())

  test('on their way: it says so, and names no filter by its key', () => {
    render(<FiltersDrawer {...props} />)
    const drawer = screen.getByRole('dialog', { name: 'Filters' })
    expect(within(drawer).getByText('Loading filters')).toBeInTheDocument()
    expect(drawer.textContent).not.toMatch(KEY)
    expect(within(drawer).queryByRole('alert')).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Clear all' })) // the screen can be cleared all the same
    expect(props.onClear).toHaveBeenCalledTimes(1)
  })
  test('not to be had: it says that, offers Retry, and the rules in use are in words and can come off', () => {
    render(<FiltersDrawer {...props} metaError={new Error('screener meta 500')} />)
    const drawer = screen.getByRole('dialog', { name: 'Filters' })
    expect(within(drawer).getByRole('alert')).toHaveTextContent("Filters couldn't be loaded.")
    expect(within(drawer).queryByText('Loading filters')).toBeNull()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Retry' }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(within(drawer).getByRole('button', { name: 'Remove Price: ≥ $10' }))
    expect(props.onSetFilter).toHaveBeenCalledWith('price', null)
  })
  test('here: the list of filters, and nothing about loading', () => {
    render(<FiltersDrawer {...props} meta={meta} />)
    const drawer = screen.getByRole('dialog', { name: 'Filters' })
    expect(within(drawer).queryByText('Loading filters')).toBeNull()
    expect(within(drawer).queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(within(drawer).getAllByRole('button', { name: /^Price/ }).length).toBeGreaterThan(0)
  })
})

describe('the column chooser', () => {
  function Chooser(props) {
    const btn = useRef(null)
    return <ColumnChooser keys={['price', 'sma200_rising']} own={null} open setOpen={vi.fn()} onChange={vi.fn()} btn={btn} setup={false} onSetup={vi.fn()} {...props} />
  }
  test('the columns shown are named, and it says the others are on their way or not to be had', () => {
    const { rerender } = render(<Chooser />)
    const panel = screen.getByRole('dialog', { name: 'Columns' })
    expect(panel).toHaveTextContent('Loading the other columns…')
    expect(panel.textContent).not.toMatch(KEY)
    fireEvent.change(screen.getByRole('textbox', { name: 'Find a column' }), { target: { value: 'zzz' } })
    expect(panel).not.toHaveTextContent('No column matches') // that is not known yet
    rerender(<Chooser failed />)
    expect(panel).toHaveTextContent("The other columns couldn't be loaded.")
    rerender(<Chooser meta={{ filters: [], categories: [], views: [] }} />)
    expect(panel).toHaveTextContent('No column matches “zzz”.')
  })
})
