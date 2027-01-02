// Wave 9 Task 9.16: the routine editor. Every assertion reads what the member SEES (text, roles, names, values) or what
// the server is SENT (method, path, If-Match, body), never component state. `fetch` is a fake routines server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react'
import RoutineEditorSheet from './RoutineEditorSheet'
import { openRoutineEditor } from './openRoutineEditor'
import { installServer, routine, STARTERS } from './__fixtures__/toolsServer'
import { choiceBtn, choicesOf, choose, chosen, openOptions, pressOption } from '../../../tabs/__tests__/menuDoors'

const bp = vi.hoisted(() => ({ touch: false }))
vi.mock('../../../../../hooks/useBreakpoint', () => ({
  useIsPhone: () => false, useIsTouch: () => bp.touch, useIsTablet: () => false, useIsDesktop: () => !bp.touch,
  useHasCoarsePointer: () => bp.touch, useHasNoHover: () => bp.touch,
}))

const setOnline = (v) => Object.defineProperty(globalThis.navigator, 'onLine', { value: v, configurable: true })
// The reminder's local line reads a pinned instant and zone, never the wall clock (a Monday, EDT against CDT).
const NOW = new Date('2026-10-26T14:00:00Z')
const S_CAP = 'You have 30 routines. Archive one in My tools to make room.'
const S_CONFLICT = 'Changed in another tab. Reload to see the newer version.'

let net
beforeEach(() => {
  bp.touch = false
  setOnline(true)
  net = installServer({ tools: { r1: routine() } })
})
afterEach(() => { cleanup(); setOnline(true) })

function mount(props = {}) {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  render(<RoutineEditorSheet onClose={onClose} onSaved={onSaved} zone="America/Chicago" now={NOW} {...props} />)
  return { onClose, onSaved }
}
const itemInputs = () => screen.queryAllByRole('textbox', { name: /^Item \d+$/ })
const itemValues = () => itemInputs().map((i) => i.value)
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))
const lastBody = (method, path) => { const c = net.sent(method, path); return c[c.length - 1]?.body }
const live = () => screen.getByTestId('tool-editor-live')
/** The ready-made routines have arrived: "Start from" is on the form. */
const startersIn = () => screen.findByRole('button', { name: 'Start from: A blank routine' })
const tick = (name) => screen.getByRole('checkbox', { name })
const NOT_DONE = "Counts when it didn't happen"
/** One item's suggestion, from its "…": the second view of the menu, then a row. */
function suggestFor(n, option) {
  pressOption(`item ${n}`, 'Suggest from my trades')
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: option }))
}
/** Whether an item counts when it did not happen, as its "…" shows it. The menu is closed again. */
function countsWhenNot(n) {
  const on = within(openOptions(`item ${n}`)).getByRole('menuitemcheckbox', { name: NOT_DONE }).getAttribute('aria-checked')
  fireEvent.keyDown(document.activeElement, { key: 'Escape' })
  return on === 'true'
}

describe('a new routine', () => {
  it('create_from_starter_premarket_items_exact', async () => {
    const { onSaved, onClose } = mount()
    expect(await screen.findByRole('heading', { name: 'New routine' })).toBeTruthy()
    await startersIn()
    expect(choicesOf('Start from')).toEqual(['A blank routine', ...STARTERS.map((s) => s.name)])
    choose('Start from', 'Pre-market routine')
    expect(chosen('Start from')).toBe('Pre-market routine')
    expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('Pre-market routine')
    expect(itemValues()).toEqual(STARTERS[0].items.map((i) => i.text))
    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    const body = lastBody('POST', '/api/j2/routines')
    expect(body.name).toBe('Pre-market routine')
    expect(body.items).toEqual(STARTERS[0].items)                 // exactly the starter: words, negatives, suggestions
    expect(body.schedule).toEqual({ kind: 'every' })
    expect(body.settings).toEqual({ done_share: 1, strict: false, reminder: null })
    expect(body).not.toHaveProperty('sourceTemplateKey')
    expect(onSaved.mock.calls[0][0]).toMatchObject({ id: 'r-new', name: 'Pre-market routine' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('a starter with negatives and suggestions keeps them exactly', async () => {
    mount()
    await startersIn()
    choose('Start from', 'Rules I keep')
    save()
    await waitFor(() => expect(net.sent('POST', '/api/j2/routines')).toHaveLength(1))
    expect(lastBody('POST', '/api/j2/routines').items).toEqual(STARTERS[3].items)
  })

  it('"A blank routine" takes a ready-made one back, and the choice leaves once the form is the member\'s own', async () => {
    mount()
    await startersIn()
    choose('Start from', 'Pre-market routine')
    choose('Start from', 'A blank routine')
    expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('')
    expect(itemValues()).toEqual([''])
    choose('Start from', 'Pre-market routine')
    fireEvent.change(itemInputs()[0], { target: { value: 'Read my own list' } })
    expect(screen.queryByRole('button', { name: /^Start from/ })).toBeNull()     // it would throw that away
  })

  it('opened with starter: premarket, the form starts from it and Escape closes without asking', async () => {
    const { onClose } = mount({ starter: 'premarket' })
    await waitFor(() => expect(itemValues()).toEqual(STARTERS[0].items.map((i) => i.text)))
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(screen.queryByRole('heading', { name: 'Keep your changes?' })).toBeNull()
  })

  it('import_day_rules_fills_items', async () => {
    mount()
    await startersIn()
    fireEvent.click(screen.getByRole('button', { name: 'Import my day rules' }))
    await waitFor(() => expect(itemValues()).toEqual(['Stop on every trade', 'No trades in the first 5 minutes']))
    expect(net.sent('GET', '/api/j2/routines/import-day-rules')).toHaveLength(1)
    await waitFor(() => expect(live()).toHaveTextContent('Added 2 rules from your day checklists.'))
    // a second import adds after what is there, and never past 25 items
    fireEvent.change(itemInputs()[0], { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Import my day rules' }))
    await waitFor(() => expect(itemValues()).toEqual(['Mine', 'No trades in the first 5 minutes', 'Stop on every trade']))
  })

  it('an import with no rules says so and adds nothing', async () => {
    net = installServer({ labels: [] })
    mount()
    await startersIn()
    fireEvent.click(screen.getByRole('button', { name: 'Import my day rules' }))
    await waitFor(() => expect(live()).toHaveTextContent('Your day checklists have no rules to import yet.'))
    expect(itemValues()).toEqual([''])
  })

  it('negative_and_suggest_options', async () => {
    mount()
    await startersIn()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Rules' } })
    fireEvent.change(itemInputs()[0], { target: { value: 'Max trades' } })
    // what an item can do is behind its "…"; what is on is said under it
    expect(within(openOptions('item 1')).getAllByRole('menuitem').map((el) => el.textContent.trim())).toEqual(['Suggest from my trades', 'Remove'])
    expect(countsWhenNot(1)).toBe(false)
    expect(screen.queryByText(`${NOT_DONE}.`)).toBeNull()
    fireEvent.click(within(openOptions('item 1')).getByRole('menuitemcheckbox', { name: NOT_DONE }))
    expect(countsWhenNot(1)).toBe(true)
    expect(screen.getByText(`${NOT_DONE}.`)).toBeTruthy()
    pressOption('item 1', 'Suggest from my trades')
    expect(within(screen.getByRole('menu')).getAllByRole('menuitemradio').map((o) => o.textContent.trim())).toEqual([
      'Off', 'Stop on every trade', 'Max trades in a day', 'Stayed under my daily loss limit',
      'No trade soon after a loss', 'No revenge trades',
    ])
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'Max trades in a day' }))
    expect(chosen('Most trades in a day')).toBe('3')
    choose('Most trades in a day', '5')
    expect(screen.getByText('From your trades it suggests a tick when: Max 5 trades. You still tick it.')).toBeTruthy()
    suggestFor(1, 'No trade soon after a loss')
    expect(chosen('Minutes after a loss')).toBe('10')
    expect(screen.getByText('From your trades it suggests a tick when: No trade within 10 min of a loss. You still tick it.')).toBeTruthy()
    suggestFor(1, 'Max trades in a day')
    choose('Most trades in a day', '5')
    save()
    await waitFor(() => expect(net.sent('POST', '/api/j2/routines')).toHaveLength(1))
    expect(lastBody('POST', '/api/j2/routines').items).toEqual([
      { text: 'Max trades', negative: true, suggest: { rule: 'max_trades', n: 5 } },
    ])
  })

  it('items: add, rename, reorder and remove, at most 25', async () => {
    mount()
    await startersIn()
    fireEvent.change(itemInputs()[0], { target: { value: 'A' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add an item' }))
    expect(document.activeElement).toBe(itemInputs()[1])        // focus goes to the new item
    fireEvent.change(itemInputs()[1], { target: { value: 'B' } })
    fireEvent.click(screen.getByRole('button', { name: 'Move item 2 up' }))
    expect(itemValues()).toEqual(['B', 'A'])
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move item 1 up' }))
    pressOption('item 1', 'Remove')
    expect(itemValues()).toEqual(['A'])
    expect(document.activeElement).toBe(itemInputs()[0])         // focus goes to the item that took its place
    // ONE role query, clicked 30 times: a role query per click computes the accessible name of every element in a
    // DOM growing to 25 items, and that alone took this test past its 15 s timeout (16 s alone on master). The
    // button is the same element throughout; if it were re-created, clicks on the stale one would add nothing and
    // the 25 below would fail, and the re-query after the loop must find this same element.
    const addOnce = screen.getByRole('button', { name: 'Add an item' })
    for (let i = 0; i < 30; i += 1) fireEvent.click(addOnce)
    expect(itemInputs()).toHaveLength(25)
    const add = screen.getByRole('button', { name: 'Add an item' })
    expect(add).toBe(addOnce)
    expect(add.getAttribute('aria-disabled')).toBe('true')
    expect(add.hasAttribute('disabled')).toBe(false)              // aria-disabled plus a guard, never `disabled`
    expect(screen.getByText('A routine can hold up to 25 items.')).toBeTruthy()
  })

  it('Enter in an item goes on to the next one, and makes one after the last', async () => {
    mount()
    await startersIn()
    const [first] = itemInputs()
    fireEvent.keyDown(first, { key: 'Enter' })
    expect(itemInputs()).toHaveLength(1)                          // an empty last item makes no second empty one
    fireEvent.change(first, { target: { value: 'A' } })
    fireEvent.keyDown(first, { key: 'Enter' })
    expect(itemInputs()).toHaveLength(2)
    expect(document.activeElement).toBe(itemInputs()[1])
    fireEvent.change(itemInputs()[1], { target: { value: 'B' } })
    fireEvent.keyDown(itemInputs()[0], { key: 'Enter' })
    expect(itemInputs()).toHaveLength(2)                          // from the first: on to the second, nothing made
    expect(document.activeElement).toBe(itemInputs()[1])
  })

  it('schedule_weekdays_toggles', async () => {
    mount()
    await startersIn()
    expect(chosen('When it runs')).toBe('Every trading day')
    expect(choicesOf('When it runs')).toEqual(['Every trading day', 'Chosen weekdays', 'Only days I trade'])
    expect(screen.queryByRole('group', { name: 'Weekdays' })).toBeNull()
    choose('When it runs', 'Chosen weekdays')
    const days = screen.getByRole('group', { name: 'Weekdays' })
    const day = (name) => within(days).getByRole('checkbox', { name })
    expect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => day(d).checked)).toEqual([true, true, true, true, true])
    expect(within(days).getAllByRole('checkbox')).toHaveLength(5)
    fireEvent.click(day('Tue'))
    fireEvent.click(day('Thu'))
    expect(day('Tue').checked).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'MWF' } })
    fireEvent.change(itemInputs()[0], { target: { value: 'x' } })
    save()
    await waitFor(() => expect(net.sent('POST', '/api/j2/routines')).toHaveLength(1))
    expect(lastBody('POST', '/api/j2/routines').schedule).toEqual({ kind: 'weekdays', days: [0, 2, 4] })
  })

  it('no weekday chosen is refused beside the schedule, and nothing is sent', async () => {
    mount()
    await startersIn()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'N' } })
    fireEvent.change(itemInputs()[0], { target: { value: 'x' } })
    choose('When it runs', 'Only days I trade')
    choose('When it runs', 'Chosen weekdays')
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) fireEvent.click(tick(d))
    save()
    expect(await screen.findByText('Pick when this routine runs.')).toBeTruthy()
    expect(document.activeElement).toBe(choiceBtn('When it runs'))
    expect(net.sent('POST', '/api/j2/routines')).toHaveLength(0)
  })

  it('reminder_off_by_default_shows_local_time_line', async () => {
    mount()
    await startersIn()
    expect(tick('Remind me').checked).toBe(false)
    expect(screen.queryByLabelText('Reminder time (ET)')).toBeNull()
    fireEvent.click(tick('Remind me'))
    const time = screen.getByLabelText('Reminder time (ET)')
    expect(time.type).toBe('time')
    expect(time.value).toBe('09:00')
    expect(time.step).toBe('300')                                  // every 5 minutes of the day
    expect(screen.getByText('9:00 ET · 8:00 your time')).toBeTruthy()
    expect(screen.getByText('Through the alert bell only.')).toBeTruthy()
    fireEvent.change(time, { target: { value: '15:45' } })
    expect(screen.getByText('15:45 ET · 14:45 your time')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'R' } })
    fireEvent.change(itemInputs()[0], { target: { value: 'x' } })
    choose('Counts as done with', '3 of 4 items')
    fireEvent.click(tick('Count skipped days as not done'))
    save()
    await waitFor(() => expect(net.sent('POST', '/api/j2/routines')).toHaveLength(1))
    expect(lastBody('POST', '/api/j2/routines').settings).toEqual({
      done_share: 0.75, strict: true, reminder: { on: true, time_et: '15:45' },
    })
  })

  it('a time between two steps goes to the nearest 5 minutes, on the form and to the server', async () => {
    mount({ starter: 'premarket' })
    await waitFor(() => expect(itemInputs()).toHaveLength(5))
    fireEvent.click(tick('Remind me'))
    const time = screen.getByLabelText('Reminder time (ET)')
    fireEvent.change(time, { target: { value: '09:03' } })
    fireEvent.blur(time)
    expect(time.value).toBe('09:05')
    fireEvent.change(time, { target: { value: '23:59' } })
    save()                                                         // Enter in the field saves without leaving it
    await waitFor(() => expect(net.sent('POST', '/api/j2/routines')).toHaveLength(1))
    expect(lastBody('POST', '/api/j2/routines').settings.reminder).toEqual({ on: true, time_et: '00:00' })
  })

  it('count_cap_sentence', async () => {
    const { onClose } = mount({ starter: 'premarket' })
    await waitFor(() => expect(itemInputs()).toHaveLength(5))
    net.refuseNext('POST', '/api/j2/routines', 409, { code: 'count_cap', message: S_CAP })
    save()
    expect(await screen.findByText(S_CAP)).toBeTruthy()
    await waitFor(() => expect(live()).toHaveTextContent(S_CAP))
    expect(itemInputs()).toHaveLength(5)                          // the draft stays
    expect(onClose).not.toHaveBeenCalled()
  })

  it('field_refusal_beside_field', async () => {
    mount({ starter: 'premarket' })
    await waitFor(() => expect(itemInputs()).toHaveLength(5))
    const S = 'A name can be at most 80 characters.'   // the server's own sentence (placement is an exact match)
    net.refuseNext('POST', '/api/j2/routines', 400, { code: 'invalid', message: S })
    save()
    const name = screen.getByRole('textbox', { name: 'Name' })
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'))
    const err = document.getElementById(name.getAttribute('aria-describedby').split(' ').find((id) => document.getElementById(id)?.textContent === S))
    expect(err).toBeTruthy()
    expect(name.closest('[data-field-box]').contains(err)).toBe(true)    // beside the field, not only in the footer
    expect(document.activeElement).toBe(name)
    // an item refusal lands by the items
    const S2 = 'An item can be at most 200 characters.'
    net.refuseNext('POST', '/api/j2/routines', 400, { code: 'invalid', message: S2 })
    save()
    const items = await screen.findByRole('group', { name: 'Items' })
    await waitFor(() => expect(within(items).getByText(S2)).toBeTruthy())
  })

  it('client-side limits are refused before any request', async () => {
    mount()
    await startersIn()
    save()
    expect(await screen.findByText('Give the routine a name.')).toBeTruthy()
    expect(screen.getByText('Add at least one item.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'x'.repeat(81) } })
    fireEvent.change(itemInputs()[0], { target: { value: 'y'.repeat(201) } })
    save()
    expect(await screen.findByText('A name can be at most 80 characters.')).toBeTruthy()
    expect(screen.getByText('An item can be at most 200 characters.')).toBeTruthy()
    expect(net.sent('POST')).toHaveLength(0)
  })

  it('offline: Save says so and sends nothing', async () => {
    mount({ starter: 'premarket' })
    await waitFor(() => expect(itemInputs()).toHaveLength(5))
    setOnline(false)
    save()
    await waitFor(() => expect(live()).toHaveTextContent("You're offline. Try again when you're back online."))
    expect(net.sent('POST', '/api/j2/routines')).toHaveLength(0)
  })
})

describe('editing a routine', () => {
  it('save_sends_if_match_and_conflict_keeps_draft', async () => {
    const { onSaved, onClose } = mount({ routineId: 'r1' })
    expect(await screen.findByRole('heading', { name: 'Edit routine' })).toBeTruthy()
    const name = await screen.findByRole('textbox', { name: 'Name' })
    expect(name.value).toBe('Pre-market routine')
    expect(screen.queryByRole('button', { name: /^Start from/ })).toBeNull()   // the starters are for new routines only
    // another tab saved meanwhile
    net.store.set('r1', routine({ name: 'Morning prep', etag: 8 }))
    fireEvent.change(name, { target: { value: 'My prep' } })
    save()
    expect(await screen.findByText(S_CONFLICT)).toBeTruthy()
    const put = net.sent('PUT', '/api/j2/routines/r1')
    expect(put).toHaveLength(1)
    expect(put[0].headers['If-Match']).toBe('7')
    expect(put[0].body.items).toEqual([
      { id: 'i1', text: 'Read the morning wire', negative: false, suggest: null },
      { id: 'i2', text: 'No revenge trades', negative: true, suggest: { rule: 'no_revenge' } },
    ])
    expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('My prep')     // the draft is kept
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('Morning prep'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'My prep' } })
    expect(screen.getByRole('textbox', { name: 'Name' }).value, 'typed right after "Reload", it is kept').toBe('My prep')
    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(net.sent('PUT', '/api/j2/routines/r1')[1].headers['If-Match']).toBe('8')
  })

  it('a reminder kept on the routine is shown on, with its time', async () => {
    net = installServer({ tools: { r1: routine({ schedule: { kind: 'weekdays', days: [0, 2] }, settings: { done_share: 0.5, strict: true, reminder: { on: true, time_et: '08:30' } } }) } })
    mount({ routineId: 'r1' })
    await screen.findByRole('textbox', { name: 'Name' })
    expect(tick('Remind me').checked).toBe(true)
    expect(screen.getByLabelText('Reminder time (ET)').value).toBe('08:30')
    expect(screen.getByText('8:30 ET · 7:30 your time')).toBeTruthy()
    expect(chosen('When it runs')).toBe('Chosen weekdays')
    expect(tick('Tue').checked).toBe(false)
    expect(chosen('Counts as done with')).toBe('Half the items')
    expect(tick('Count skipped days as not done').checked).toBe(true)
    // turning it off keeps the time on the routine, off
    fireEvent.click(tick('Remind me'))
    save()
    await waitFor(() => expect(net.sent('PUT', '/api/j2/routines/r1')).toHaveLength(1))
    expect(lastBody('PUT', '/api/j2/routines/r1').settings.reminder).toEqual({ on: false, time_et: '08:30' })
  })

  it('Save with nothing changed closes without a request', async () => {
    const { onClose } = mount({ routineId: 'r1' })
    await screen.findByRole('textbox', { name: 'Name' })
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(net.sent('PUT')).toHaveLength(0)
  })

  it('Escape asks "Keep your changes?" only when something changed, and Escape there goes back one level', async () => {
    const { onClose } = mount({ routineId: 'r1' })
    const name = await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: 'Changed' } })
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(await screen.findByRole('heading', { name: 'Keep your changes?' })).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })                 // back one level, to the form
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Keep your changes?' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('Changed')
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Discard them' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(net.sent('PUT')).toHaveLength(0)
  })

  it('"Save them" from the question saves, and "Keep editing" goes back to the form', async () => {
    const { onSaved } = mount({ routineId: 'r1' })
    const name = await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.change(name, { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save them' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(lastBody('PUT', '/api/j2/routines/r1').name).toBe('Changed')
  })

  it('Save is aria-disabled with a guard while saving: a second press sends nothing more', async () => {
    let release
    const real = globalThis.fetch
    globalThis.fetch = vi.fn((url, init) => (init?.method === 'PUT' ? new Promise((r) => { release = () => r(real(url, init)) }) : real(url, init)))
    mount({ routineId: 'r1' })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Changed' } })
    save()
    const btn = await screen.findByRole('button', { name: 'Saving…' })
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(btn)
    expect(globalThis.fetch.mock.calls.filter(([, i]) => i?.method === 'PUT')).toHaveLength(1)
    await act(async () => { release() })
  })
})

describe('managing a routine from its editor', () => {
  it('Used in lists its notes; archive says what happens and the form turns read-only with Restore', async () => {
    mount({ routineId: 'r1' })
    await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.click(screen.getByRole('button', { name: 'Used in 2 notes' }))
    expect(await screen.findByRole('heading', { name: '“Pre-market routine” is in 2 notes' })).toBeTruthy()
    expect(await screen.findByRole('link', { name: /Note 1/ })).toBeTruthy()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })               // back one level
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Used in 2 notes' })))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    expect(await screen.findByText('It stays in your 2 notes. Its history is kept.')).toBeTruthy()
    // inside the editor, Back says it returns to the routine (My tools passes the list label instead)
    expect(screen.getByRole('button', { name: 'Back to the routine' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Archive routine' }))
    expect(await screen.findByText('Archived routine, history only')).toBeTruthy()
    expect(net.sent('POST', '/api/j2/routines/r1/archive')).toHaveLength(1)
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()          // history only: nothing to edit
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByRole('textbox', { name: 'Name' })).toBeTruthy()
    expect(net.sent('POST', '/api/j2/routines/r1/unarchive')).toHaveLength(1)   // the block layer's one restore write
  })

  it('Duplicate and Archive wait for a clean form', async () => {
    mount({ routineId: 'r1' })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Changed' } })
    const dup = screen.getByRole('button', { name: 'Duplicate' })
    expect(dup.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(dup)
    expect(net.sent('POST', '/api/j2/routines/r1/duplicate')).toHaveLength(0)
    expect(screen.getByText('Save or discard your changes first.')).toBeTruthy()
    const arch = screen.getByRole('button', { name: 'Archive' })
    expect(arch.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(arch)
    expect(screen.queryByRole('button', { name: 'Archive routine' })).toBeNull()
    expect(net.sent('POST', '/api/j2/routines/r1/archive')).toHaveLength(0)
  })

  it('Duplicate makes a copy and opens it', async () => {
    mount({ routineId: 'r1' })
    await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('Pre-market routine copy'))
    await waitFor(() => expect(live()).toHaveTextContent('Made a copy. You are editing “Pre-market routine copy”.'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Copy 2' } })
    save()
    await waitFor(() => expect(net.sent('PUT', '/api/j2/routines/r1-copy')).toHaveLength(1))
  })

  it('delete needs the name typed (the My tools pattern), then Undo brings it back archived', async () => {
    net = installServer({ tools: { r1: routine({ archived: true }) } })
    mount({ routineId: 'r1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('heading', { name: 'Delete “Pre-market routine”?' })).toBeTruthy()
    const field = screen.getByRole('textbox', { name: 'Type Pre-market routine to confirm' })
    expect(document.activeElement).toBe(field)
    const go = screen.getByRole('button', { name: 'Delete' })
    expect(go.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(go)
    expect(net.sent('POST', '/api/j2/routines/r1/delete')).toHaveLength(0)
    fireEvent.change(field, { target: { value: 'Pre-market routine' } })
    expect(screen.getByText('The name matches.')).toBeTruthy()
    net.refuseNext('POST', '/api/j2/routines/r1/delete', 400, { code: 'invalid', message: 'SERVER: type the name.' })
    fireEvent.click(go)
    expect(await screen.findByText('SERVER: type the name.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('“Pre-market routine” moved to Recently deleted. It\'s kept for 30 days.')).toBeTruthy()
    expect(net.sent('POST', '/api/j2/routines/r1/delete').at(-1).body).toEqual({ typedName: 'Pre-market routine' })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('Archived routine, history only')).toBeTruthy()
    expect(net.sent('POST', '/api/j2/routines/r1/undelete')).toHaveLength(1)
  })
})

describe('openRoutineEditor', () => {
  it('mounts on its own root, one at a time, and returns focus to the opener on close', async () => {
    const opener = document.createElement('button')
    opener.textContent = 'Edit routine'
    document.body.appendChild(opener)
    opener.focus()
    let close
    await act(async () => { close = openRoutineEditor({ routineId: 'r1' }) })
    expect(document.querySelectorAll('[data-routine-editor-root]')).toHaveLength(1)
    let again
    await act(async () => { again = openRoutineEditor({ routineId: 'r1' }) })
    expect(again).toBe(close)
    expect(document.querySelectorAll('[data-routine-editor-root]')).toHaveLength(1)
    expect(await screen.findByRole('heading', { name: 'Edit routine' })).toBeTruthy()
    await act(async () => { close(); await new Promise((r) => setTimeout(r, 5)) })
    expect(document.querySelectorAll('[data-routine-editor-root]')).toHaveLength(0)
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('from a placed block: a routine that cannot be read closes the editor and the block says why', async () => {
    const announce = vi.fn()
    await act(async () => { openRoutineEditor({ routineId: 'gone', announce }) })
    await waitFor(() => expect(announce).toHaveBeenCalledWith('Not available right now.'))
    await waitFor(() => expect(document.querySelectorAll('[data-routine-editor-root]')).toHaveLength(0))
  })

  it('onSaved hears the saved routine', async () => {
    const onSaved = vi.fn()
    let close
    await act(async () => { close = openRoutineEditor({ starter: 'premarket', onSaved }) })
    await waitFor(() => expect(itemInputs()).toHaveLength(5))
    save()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Pre-market routine' })))
    await waitFor(() => expect(document.querySelectorAll('[data-routine-editor-root]')).toHaveLength(0))
    close()
  })
})
