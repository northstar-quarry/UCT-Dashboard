import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PortfolioSettingsModal from './PortfolioSettingsModal'
import { formFrom, payloadFrom, problemsIn } from './accounts/settingsForm'

// Notebook P2a, Task 8: the Log trade checklist's opt-in lives here, behind the journal styles switch.
// The cases that predate it run with the switch off (its default), so they never see the control.
const p2a = vi.hoisted(() => ({ styles: false, pref: undefined, setPref: null }))
vi.mock('../lib/journalStylesFlag', async (orig) => ({ ...(await orig()), journalStylesEnabled: () => p2a.styles }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({
  ...(await orig()),
  default: () => ({
    prefs: p2a.pref === undefined ? {} : { notebook_log_trade_checklist: p2a.pref },
    setPref: (...a) => p2a.setPref(...a),
    loading: false,
  }),
}))
const acc = vi.hoisted(() => ({ setAccount: null, refresh: null }))
const ACCOUNTS = [{ id: 'a1', name: 'Swing trades', color: 'blue' }, { id: 'a2', name: 'Roth IRA', color: 'teal' }]
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accounts: ACCOUNTS, setAccount: (...a) => acc.setAccount(...a) }) }))
vi.mock('../hooks/useJ2Accounts', () => ({ default: () => ({ refresh: (...a) => acc.refresh(...a) }) }))

const baseSettings = {
  id: 's1',
  userId: 'u1',
  accountSize: 100_000,
  defaultStop: { mode: 'custom' },
  positionClosing: 'FIFO',
  breakevenRange: { enabled: false, unit: '$', value: 0 },
  setups: ['Breakout'],
  createdAt: '2026-04-17T00:00:00Z',
  updatedAt: '2026-04-17T00:00:00Z',
}

const show = (settings = baseSettings, props = {}) => {
  const onSave = vi.fn().mockResolvedValue({})
  const onClose = vi.fn()
  render(<PortfolioSettingsModal settings={settings} onSave={onSave} onClose={onClose} {...props} />)
  return { user: userEvent.setup({ delay: null }), onSave: props.onSave || onSave, onClose }
}
const go = (user, name) => user.click(screen.getByRole('tab', { name }))
const save = (user) => user.click(screen.getByRole('button', { name: 'Save settings' }))
const put = async (user, name, value) => { const box = screen.getByRole('spinbutton', { name }); await user.clear(box); await user.type(box, value) }
const pick = async (user, name, option) => {
  await user.click(screen.getByRole('button', { name: new RegExp(`^${name}: `) }))
  await user.click(screen.getByRole('option', { name: option }))
}

describe('PortfolioSettingsModal', () => {
  it('is a dialog named by its title, with the account beside it', () => {
    show(baseSettings, { accountName: 'Roth IRA' })
    expect(screen.getByRole('heading', { name: 'Account settings' })).toBeInTheDocument()
    expect(within(screen.getByRole('dialog', { name: /Account settings/ })).getByText('Roth IRA')).toBeInTheDocument()
  })

  it('has three groups, the first one open, and each shows its own settings only', async () => {
    const { user } = show()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Basics', 'Risk rules', 'Setups and tags'])
    expect(screen.getByRole('tab', { name: 'Basics' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Basics' })).toContainElement(screen.getByRole('spinbutton', { name: 'Account size' }))
    expect(screen.queryByLabelText(/Daily loss limit/)).toBeNull()
    await go(user, 'Risk rules')
    expect(screen.getByRole('tabpanel', { name: 'Risk rules' })).toContainElement(screen.getByLabelText(/Daily loss limit/))
    expect(screen.queryByRole('spinbutton', { name: 'Account size' })).toBeNull()
  })

  it('the arrow keys go from group to group, round the ends', async () => {
    const { user } = show()
    screen.getByRole('tab', { name: 'Basics' }).focus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('tab', { name: 'Setups and tags' })).toHaveFocus()
    expect(screen.getByRole('tab', { name: 'Setups and tags' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('tab', { name: 'Risk rules' })).toHaveFocus()
  })

  it('what was entered in one group is still there after a look at another, and is saved with it', async () => {
    const { user, onSave } = show()
    await put(user, /Position size/, '5')
    await go(user, 'Risk rules')
    await put(user, /Max risk per trade/, '1')
    await go(user, 'Basics')
    expect(screen.getByLabelText(/Position size/)).toHaveValue(5)
    await save(user)
    expect(onSave.mock.calls[0][0]).toMatchObject({ defaultSizePct: 5, maxRiskPerTradePct: 1 })
  })

  // R-M2-1 (b): the prop is `noSpecificAccount` (accountId == null), never a second `isAllAccounts`.
  // R-M2-2 M-2: the sentence is chosen by WHY no account is selected (`noAccountReason`, from
  // useJ2Settings), and it never claims to show "the Default account's settings" (they are the legacy row).
  it.each([
    ['all', 'All accounts is selected. Settings belong to one account: choose which.'],
    ['pending', 'Your accounts are still loading. Settings can be saved once one account is selected.'],
    ['accounts-error', "Your accounts couldn't load, so these settings can't be saved right now."],
    ['no-accounts', "You don't have a Journal account yet, so these settings can't be saved."],
    [undefined, 'Select a single account at the top of the page to edit its settings.'],
  ])('no specific account, reason %s: its own sentence, no field to fill in, Save disabled', (reason, sentence) => {
    show(baseSettings, { noSpecificAccount: true, noAccountReason: reason })
    expect(screen.getByRole('status').textContent).toBe(sentence)
    expect(screen.queryByText(/Default account/)).toBeNull()
    expect(screen.queryByDisplayValue('100000')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  })
  it('all accounts: one can be chosen here', async () => {
    acc.setAccount = vi.fn()
    const { user } = show(baseSettings, { noSpecificAccount: true, noAccountReason: 'all' })
    await user.click(screen.getByRole('button', { name: 'Roth IRA' }))
    expect(acc.setAccount).toHaveBeenCalledWith('a2')
  })
  it('accounts that did not load: they can be read again here', async () => {
    acc.refresh = vi.fn()
    const { user } = show(baseSettings, { noSpecificAccount: true, noAccountReason: 'accounts-error' })
    expect(screen.queryByRole('button', { name: 'Roth IRA' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(acc.refresh).toHaveBeenCalledTimes(1)
  })
  it('with one account selected: no banner, and Save is enabled', () => {
    show(baseSettings, { noSpecificAccount: false, noAccountReason: null })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save settings' })).not.toBeDisabled()
  })

  // Round B fix 1: an unset size is shown as unset, and saving the field says so to the server.
  describe('account size the member never set', () => {
    const unset = { ...baseSettings, accountSizeIsDefault: true, defaultAccountSize: 100_000 }
    it('is an empty field with the default named, never pre-filled as theirs', () => {
      show(unset)
      expect(screen.queryByDisplayValue('100000')).toBeNull()
      expect(screen.getByText('Not set: $100,000 is used until you fill it in.')).toHaveAttribute('data-private')
    })
    it('saved untouched: the stored size goes back unmarked', async () => {
      const { user, onSave } = show(unset)
      await save(user)
      expect(onSave.mock.calls[0][0]).toMatchObject({ accountSize: 100_000, accountSizeTouched: false })
    })
    it('typed exactly the default: sent as touched, so it counts as theirs', async () => {
      const { user, onSave } = show(unset)
      await user.type(screen.getByPlaceholderText('Not set'), '100000')
      expect(screen.queryByText(/^Not set:/)).toBeNull()
      await save(user)
      expect(onSave.mock.calls[0][0]).toMatchObject({ accountSize: 100_000, accountSizeTouched: true })
    })
    it('a member-set size is pre-filled and has no hint', () => {
      show({ ...baseSettings, accountSizeIsDefault: false })
      expect(screen.getByDisplayValue('100000')).toBeInTheDocument()
      expect(screen.queryByText(/^Not set:/)).toBeNull()
    })
    it('a member-set size that is cleared stays as it was, and the field says so', async () => {
      const { user, onSave } = show({ ...baseSettings, accountSize: 50_000, accountSizeIsDefault: false })
      await user.clear(screen.getByRole('spinbutton', { name: 'Account size' }))
      expect(screen.getByText('Left empty, it stays $50,000.')).toBeInTheDocument()
      await save(user)
      expect(onSave.mock.calls[0][0]).toMatchObject({ accountSize: 50_000, accountSizeTouched: false })
    })
  })

  it('calls onSave with canonical payload on Save settings click', async () => {
    const { user, onSave, onClose } = show()
    await save(user)
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.accountSize).toBe(100_000)
    expect(payload.defaultStop).toEqual({ mode: 'custom' })
    expect(payload.positionClosing).toBe('FIFO')
    expect(payload.breakevenRange).toEqual({ enabled: false, unit: '$', value: 0 })
    expect(payload.setups).toEqual(['Breakout'])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('what the account has already goes back as it was', () => {
    const full = {
      ...baseSettings, accountSize: 42_000, defaultStop: { mode: 'bar_low_high', buffer: 0.25, bufferUnit: '%' }, positionClosing: 'LIFO',
      breakevenRange: { enabled: true, unit: '%', value: 0.5 }, setupRules: { Breakout: [{ id: 'r1', label: 'Volume' }] }, shareJournalData: true, tradingMode: 'options',
      defaultSizePct: 5, defaultRMultipleTarget: 2.5, maxRiskPerTradePct: 1, dailyLossLimitPct: 2, coolingOffMinutesAfterLoss: 15,
      noTradeWindowsET: [{ start: '11:30', end: '13:30', label: 'Lunch' }], aPlusSetups: ['Breakout'], aPlusRiskMultiplier: 1.5,
      regimeSizeMultipliers: { green: 1, amber: 0.75, orange: 0.5, red: 0 }, mistakeTags: ['early_exit'], emotionTags: ['calm'],
      lossStreakThreshold: 4, winStreakThreshold: 6, staleHoldDaysThreshold: 45, compassEnabled: false,
    }
    const { id: _id, userId: _u, createdAt: _c, updatedAt: _up, ...kept } = full
    expect(payloadFrom(formFrom(full), full)).toEqual({ ...kept, accountSizeTouched: false })
    expect(problemsIn(formFrom(full))).toEqual({})
  })

  it('shareJournalData toggle ships in the save payload', async () => {
    const { user, onSave } = show()
    const toggle = screen.getByRole('checkbox', { name: /Share this account’s trades with the community.*open positions and your notes on them/i })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await save(user)
    expect(onSave.mock.calls[0][0].shareJournalData).toBe(true)
  })

  it('Compass is on until the member turns it off', async () => {
    const { user, onSave } = show()
    const toggle = screen.getByRole('checkbox', { name: /^Compass/ })
    expect(toggle).toBeChecked()
    await user.click(toggle)
    await save(user)
    expect(onSave.mock.calls[0][0].compassEnabled).toBe(false)
  })

  it('calls onClose without onSave on Cancel', async () => {
    const { user, onSave, onClose } = show()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Low or high of the bar', 'Room beyond the bar', '0.2', { mode: 'bar_low_high', buffer: 0.2, bufferUnit: '$' }],
    ['A fixed dollar risk', 'Risk', '300', { mode: 'fixed_dollar_risk', amount: 300 }],
    ['A fixed distance in %', 'Distance (%)', '8', { mode: 'fixed_percent_distance', percent: 8 }],
  ])('the stop "%s" brings its own number', async (option, label, typed, saved) => {
    const { user, onSave } = show()
    expect(screen.queryByRole('spinbutton', { name: label })).toBeNull()
    await pick(user, 'Stop', option)
    await put(user, label, typed)
    await save(user)
    expect(onSave.mock.calls[0][0].defaultStop).toEqual(saved)
  })

  it('the choices ship in the save payload', async () => {
    const { user, onSave } = show()
    await pick(user, 'This account trades', 'Options only')
    await pick(user, 'A sale closes', 'Newest shares first (LIFO)')
    await pick(user, 'Counts as breakeven, counted in', '%')
    await put(user, 'Counts as breakeven', '0.5')
    await save(user)
    expect(onSave.mock.calls[0][0]).toMatchObject({ tradingMode: 'options', positionClosing: 'LIFO', breakevenRange: { enabled: true, unit: '%', value: 0.5 } })
  })

  it('a breakeven range of 0 says that it is off', () => {
    show()
    expect(screen.getByText('Off: every trade is a win or a loss.')).toBeInTheDocument()
  })
  it('a breakeven range says what it does with the number that is in it', () => {
    show({ ...baseSettings, breakevenRange: { enabled: true, unit: '$', value: 20 } })
    expect(screen.getByText('Within $20 either way: neither a win nor a loss.')).toBeInTheDocument()
  })
  it('a breakeven range that was changed says that it changes no trade already closed', async () => {
    const { user } = show({ ...baseSettings, breakevenRange: { enabled: true, unit: '$', value: 20 } })
    await put(user, 'Counts as breakeven', '50')
    expect(screen.getByText('Within $50 either way: neither a win nor a loss. Trades already closed keep their result.')).toBeInTheDocument()
    await put(user, 'Counts as breakeven', '0')
    expect(screen.getByText('Off: every trade is a win or a loss. Trades already closed keep their result.')).toBeInTheDocument()
    await put(user, 'Counts as breakeven', '20')
    expect(screen.getByText('Within $20 either way: neither a win nor a loss.')).toBeInTheDocument()
  })

  it('Esc closes the window', () => {
    const { onClose } = show()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('a press beside it closes the window, until something was changed', async () => {
    const { user, onClose } = show()
    const beside = screen.getByRole('dialog').parentElement
    await pick(user, 'This account trades', 'Shares only')
    fireEvent.mouseDown(beside)
    expect(onClose).not.toHaveBeenCalled()
  })
  it('a press beside it closes the window while nothing was changed', () => {
    const { onClose } = show()
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement)
    expect(onClose).toHaveBeenCalled()
  })

  it('Phase A guard inputs ship in the save payload', async () => {
    const { user, onSave } = show()
    await put(user, /Position size/, '5')
    await put(user, /Target \(R\)/, '2')
    await go(user, 'Risk rules')
    await put(user, /Max risk per trade/, '1')
    await save(user)
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.defaultSizePct).toBe(5)
    expect(payload.defaultRMultipleTarget).toBe(2)
    expect(payload.maxRiskPerTradePct).toBe(1)
  })

  it('Phase B guard inputs ship in the save payload', async () => {
    const { user, onSave } = show()
    await go(user, 'Risk rules')
    await put(user, /Daily loss limit/, '2')
    await put(user, /Pause after a loss/, '15')
    await user.click(screen.getByRole('button', { name: 'Add a time' }))
    await user.type(screen.getByLabelText('No-trade time 1, from'), '11:30')
    await user.type(screen.getByLabelText('No-trade time 1, to'), '13:30')
    await save(user)
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.dailyLossLimitPct).toBe(2)
    expect(payload.coolingOffMinutesAfterLoss).toBe(15)
    expect(payload.noTradeWindowsET).toEqual([{ start: '11:30', end: '13:30', label: '' }])
  })

  it('a no-trade time nothing was entered in is left out; one with a single time stops the save', async () => {
    const { user, onSave } = show()
    await go(user, 'Risk rules')
    await user.click(screen.getByRole('button', { name: 'Add a time' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await user.type(screen.getByLabelText('No-trade time 1, from'), '11:30')
    expect(screen.queryByRole('alert')).toBeNull()
    await save(user)
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter both times.')
    fireEvent.change(screen.getByLabelText('No-trade time 1, from'), { target: { value: '' } })
    await save(user)
    expect(onSave.mock.calls[0][0].noTradeWindowsET).toEqual([])
  })

  it('Phase C A+ inputs ship in the save payload', async () => {
    const { user, onSave } = show({ ...baseSettings, setups: ['Bull Flag', 'Pullback'] })
    await go(user, 'Risk rules')
    await user.click(within(screen.getByRole('group', { name: 'A+ setups' })).getByRole('button', { name: 'Bull Flag' }))
    await put(user, 'Times your max risk', '1.5')
    await save(user)
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.aPlusSetups).toEqual(['Bull Flag'])
    expect(payload.aPlusRiskMultiplier).toBe(1.5)
  })
  it('the A+ multiplier says what it comes to, and what it needs', async () => {
    const { user } = show()
    await go(user, 'Risk rules')
    expect(screen.getByText('Works together with a max risk per trade.')).toBeInTheDocument()
    await put(user, /Max risk per trade/, '1')
    await put(user, 'Times your max risk', '1.5')
    expect(screen.getByText('Up to 1.5% of your account.')).toBeInTheDocument()
  })

  it('Phase D regime multipliers ship in the save payload', async () => {
    const { user, onSave } = show()
    await go(user, 'Risk rules')
    await put(user, 'Green', '1.0')
    await put(user, 'Orange', '0.5')
    // O8: the `amber` multiplier is labelled with the house word; the stored key stays `amber`.
    expect(screen.queryByLabelText(/AMBER/i)).toBeNull()
    await put(user, 'Yellow', '0.75')
    await save(user)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0].regimeSizeMultipliers).toEqual({ green: 1.0, amber: 0.75, orange: 0.5 })
  })

  it('Phase E the usual mistakes ship in the save payload, are shown in words, and are offered once', async () => {
    const { user, onSave } = show()
    await go(user, 'Setups and tags')
    await user.click(screen.getByRole('button', { name: 'Add the usual 17 mistakes' }))
    expect(within(screen.getByRole('list', { name: 'Mistakes' })).getByText('Early exit')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add the usual 17 mistakes' })).toBeNull()
    await save(user)
    const payload = onSave.mock.calls[0][0]
    expect(payload.mistakeTags).toEqual(expect.arrayContaining([
      'overtrading', 'FOMO', 'chasing', 'early_exit', 'late_entry',
      'no_stop', 'oversized', 'countertrend', 'revenge', 'ignored_thesis',
      'added_to_loser', 'cut_winner', 'broke_loss_rule', 'broke_size_rule',
      'broke_checklist', 'boredom', 'hesitation',
    ]))
    expect(payload.mistakeTags.length).toBe(17)
  })
  it('a tag is added with Enter and taken away with its cross', async () => {
    const { user, onSave } = show({ ...baseSettings, emotionTags: ['calm'] })
    await go(user, 'Setups and tags')
    await user.type(screen.getByLabelText('New feeling'), 'Tired{Enter}')
    await user.click(screen.getByRole('button', { name: 'Remove Calm' }))
    expect(within(screen.getByRole('list', { name: 'Feelings' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Tired'])
    await save(user)
    expect(onSave.mock.calls[0][0].emotionTags).toEqual(['Tired'])
  })

  it('Phase F reminder thresholds ship in the save payload', async () => {
    const { user, onSave } = show()
    await go(user, 'Risk rules')
    await put(user, 'Losses in a row today', '4')
    await put(user, 'Wins in a row', '7')
    await put(user, 'Days a position is held', '45')
    await save(user)
    const payload = onSave.mock.calls[0][0]
    expect(payload.lossStreakThreshold).toBe(4)
    expect(payload.winStreakThreshold).toBe(7)
    expect(payload.staleHoldDaysThreshold).toBe(45)
  })

  // ── P5-A2: per-setup checklists (setupRules) ─────────────────────────
  it('adds a new setup and includes it in the saved payload', async () => {
    const { user, onSave } = show()
    await go(user, 'Setups and tags')
    await user.type(screen.getByLabelText('New setup'), 'Pullback')
    await user.click(screen.getByRole('button', { name: 'Add setup' }))
    expect(within(screen.getByRole('list', { name: 'Trade setups' })).getByRole('button', { name: /^Pullback/ })).toBeInTheDocument()
    expect(screen.getByLabelText('New setup')).toHaveValue('')
    await save(user)
    expect(onSave.mock.calls[0][0].setups).toEqual(['Breakout', 'Pullback'])
  })

  it('what was typed for a list and not added yet is saved with it', async () => {
    const { user, onSave } = show()
    await go(user, 'Setups and tags')
    await user.click(screen.getByRole('button', { name: /^Breakout/ }))
    await user.type(screen.getByLabelText('New item for the Breakout checklist'), 'Volume')
    await user.type(screen.getByLabelText('New setup'), 'Pullback')
    await user.type(screen.getByLabelText('New mistake'), 'Too early')
    await user.type(screen.getByLabelText('New feeling'), 'Tired')
    await save(user)
    const payload = onSave.mock.calls[0][0]
    expect(payload).toMatchObject({ setups: ['Breakout', 'Pullback'], mistakeTags: ['Too early'], emotionTags: ['Tired'] })
    expect(payload.setupRules.Breakout.map((r) => r.label)).toEqual(['Volume'])
  })

  it('adds an item to a setup and includes setupRules in the save payload', async () => {
    const { user, onSave } = show()
    await go(user, 'Setups and tags')
    const setup = screen.getByRole('button', { name: /^Breakout/ })
    expect(setup).toHaveAttribute('aria-expanded', 'false')
    await user.click(setup)
    expect(setup).toHaveAttribute('aria-expanded', 'true')
    await user.type(screen.getByLabelText('New item for the Breakout checklist'), 'Above prior day high')
    await user.click(screen.getByRole('button', { name: 'Add item for the Breakout checklist' }))
    expect(screen.getByText('Above prior day high')).toBeInTheDocument()
    expect(setup).toHaveTextContent('Checklist of 1')

    await save(user)
    const payload = onSave.mock.calls[0][0]
    expect(payload.setupRules.Breakout).toHaveLength(1)
    expect(payload.setupRules.Breakout[0].label).toBe('Above prior day high')
    expect(typeof payload.setupRules.Breakout[0].id).toBe('string')
    expect(payload.setupRules.Breakout[0].id.length).toBeGreaterThan(0)
  })

  it('a full checklist takes no more items, and says so', async () => {
    const { user } = show({ ...baseSettings, setupRules: { Breakout: Array.from({ length: 25 }, (_, i) => ({ id: `r${i}`, label: `Item ${i}` })) } })
    await go(user, 'Setups and tags')
    await user.click(screen.getByRole('button', { name: /^Breakout/ }))
    expect(screen.getByText('A checklist holds 25 items.')).toBeInTheDocument()
    expect(screen.queryByLabelText('New item for the Breakout checklist')).toBeNull()
  })

  it('seeds existing setupRules and ships them unchanged on save', async () => {
    const { user, onSave } = show({ ...baseSettings, setupRules: { Breakout: [{ id: 'r1', label: 'Existing rule' }] } })
    await save(user)
    expect(onSave.mock.calls[0][0].setupRules).toEqual({ Breakout: [{ id: 'r1', label: 'Existing rule' }] })
  })

  it('removing a setup drops its checklist and its A+ mark from the save payload', async () => {
    const { user, onSave } = show({ ...baseSettings, aPlusSetups: ['Breakout'], setupRules: { Breakout: [{ id: 'r1', label: 'Existing rule' }] } })
    await go(user, 'Setups and tags')
    await user.click(screen.getByRole('button', { name: 'Remove Breakout' }))
    expect(screen.queryByText('Breakout')).not.toBeInTheDocument()
    await save(user)
    const payload = onSave.mock.calls[0][0]
    expect(payload.setups).toEqual([])
    expect(payload.setupRules).toEqual({})
    expect(payload.aPlusSetups).toEqual([])
  })

  it('removes an individual item via its cross', async () => {
    const { user, onSave } = show({ ...baseSettings, setupRules: { Breakout: [{ id: 'r1', label: 'Existing rule' }] } })
    await go(user, 'Setups and tags')
    await user.click(screen.getByRole('button', { name: /^Breakout/ }))
    expect(screen.getByText('Existing rule')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove “Existing rule”' }))
    expect(screen.queryByText('Existing rule')).not.toBeInTheDocument()
    await save(user)
    expect(onSave.mock.calls[0][0].setupRules).toEqual({})
  })
})

describe('PortfolioSettingsModal: what the server would refuse is said under its own field', () => {
  // [field of the form, a value just inside, a value just outside]: api/services/journal_two/settings.py.
  it.each([
    ['accountSize', '1', '0.5'],
    ['defaultSizePct', '99.9', '100'],
    ['defaultSizePct', '0.1', '0'],
    ['defaultRMultipleTarget', '20', '20.5'],
    ['maxRiskPerTradePct', '0.05', '-1'],
    ['dailyLossLimitPct', '50', '100'],
    ['coolingOffMinutesAfterLoss', '15', '12.5'],
    ['coolingOffMinutesAfterLoss', '1', '0'],
    ['aPlusRiskMultiplier', '1.05', '1'],
    ['aPlusRiskMultiplier', '10', '10.5'],
    ['green', '0', '-0.5'],
    ['red', '5', '5.1'],
    ['lossStreakThreshold', '1', '0'],
    ['winStreakThreshold', '5', '5.5'],
    ['staleHoldDaysThreshold', '30', '-3'],
    ['breakevenValue', '0', '-1'],
  ])('%s: %s is right, %s is wrong, and empty is off', (name, right, wrong) => {
    const form = formFrom(baseSettings)
    expect(problemsIn({ ...form, [name]: right })).toEqual({})
    expect(problemsIn({ ...form, [name]: '' })).toEqual({})
    expect(Object.keys(problemsIn({ ...form, [name]: wrong }))).toEqual([name])
  })
  it.each([
    [{ stopMode: 'fixed_dollar_risk', stopAmount: '0' }, 'stopAmount'],
    [{ stopMode: 'fixed_dollar_risk', stopAmount: '' }, 'stopAmount'],
    [{ stopMode: 'fixed_percent_distance', stopPercent: '100' }, 'stopPercent'],
    [{ stopMode: 'fixed_percent_distance', stopPercent: '' }, 'stopPercent'],
    [{ stopMode: 'bar_low_high', stopBuffer: '-1' }, 'stopBuffer'],
    [{ noTradeWindowsET: [{ start: '13:00', end: '11:30', label: '' }] }, 'noTradeWindowsET'],
    [{ noTradeWindowsET: [{ start: '13:00', end: '13:00', label: '' }] }, 'noTradeWindowsET'],
    [{ noTradeWindowsET: [{ start: '', end: '', label: 'Lunch' }] }, 'noTradeWindowsET'],
  ])('%o is wrong', (patch, name) => {
    expect(Object.keys(problemsIn({ ...formFrom(baseSettings), ...patch }))).toEqual([name])
  })
  it('the number of a stop that is not chosen is nobody\'s problem', () => {
    expect(problemsIn({ ...formFrom(baseSettings), stopAmount: '0', stopPercent: '', stopBuffer: '-1' })).toEqual({})
  })

  it('it is said once the field is left, and goes when it is right again', async () => {
    const { user } = show()
    const box = screen.getByLabelText(/Position size/)
    await user.type(box, '0')
    expect(screen.queryByText('Enter a number above 0 and below 100.')).toBeNull()
    await user.tab()
    const words = screen.getByText('Enter a number above 0 and below 100.')
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(box).toHaveAttribute('aria-describedby', words.id)
    await user.type(box, '.5')
    expect(screen.queryByText('Enter a number above 0 and below 100.')).toBeNull()
    expect(box).not.toHaveAttribute('aria-invalid')
  })

  it('Save opens the group of the first wrong field and puts the keyboard in it; nothing is sent', async () => {
    const { user, onSave, onClose } = show()
    await go(user, 'Risk rules')
    await put(user, /Daily loss limit/, '200')
    await go(user, 'Setups and tags')
    await save(user)
    expect(onSave).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: 'Risk rules' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText(/Daily loss limit/)).toHaveFocus()
    await put(user, /Daily loss limit/, '2')
    await save(user)
    expect(onSave.mock.calls[0][0].dailyLossLimitPct).toBe(2)
  })

  it('a save that failed is a line at the foot, and everything typed is still there', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { user, onClose } = show(baseSettings, { onSave: vi.fn().mockRejectedValue(new Error('defaultStop must be an object')) })
    await put(user, /Position size/, '5')
    await save(user)
    const line = await screen.findByRole('alert')
    expect(line).toHaveTextContent("Couldn't save your settings. Nothing was changed. Try again.")
    expect(screen.getByRole('tabpanel')).not.toContainElement(line)
    expect(screen.queryByText(/defaultStop/)).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText(/Position size/)).toHaveValue(5)
    quiet.mockRestore()
  })
})

// ── Notebook P2a, Task 8: the checklist in Log trade ─────────────────────────────────────────────
describe('PortfolioSettingsModal: the Log trade checklist opt-in (P2a)', () => {
  const NAME = /^Checklist in Log trade: /
  afterEach(() => { p2a.styles = false; p2a.pref = undefined; p2a.setPref = null })

  it('is absent with the journal styles switch off', async () => {
    p2a.styles = false
    p2a.setPref = vi.fn(async () => true)
    const { user } = show()
    await go(user, 'Setups and tags')
    expect(screen.queryByRole('button', { name: NAME })).toBeNull()
    expect(screen.queryByText(/Checklist in Log trade/)).toBeNull()
  })

  it('with the switch on: Off by default, and each choice writes the literal key with that value', async () => {
    p2a.styles = true
    p2a.setPref = vi.fn(async () => true)
    const { user } = show()
    await go(user, 'Setups and tags')
    expect(screen.getByRole('button', { name: 'Checklist in Log trade: Off' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: NAME }))
    expect(screen.getAllByRole('option').map((o) => o.querySelector('span')?.textContent)).toEqual(['Off', 'Show it', 'Show it, and warn until every item is ticked'])
    await user.click(screen.getByRole('option', { name: 'Show it' }))
    expect(p2a.setPref).toHaveBeenLastCalledWith('notebook_log_trade_checklist', 'on')
    await pick(user, 'Checklist in Log trade', 'Show it, and warn until every item is ticked')
    expect(p2a.setPref).toHaveBeenLastCalledWith('notebook_log_trade_checklist', 'on-warn')
    expect(p2a.setPref).toHaveBeenCalledTimes(2)
  })

  it('shows the stored choice', async () => {
    p2a.styles = true
    p2a.pref = 'on-warn'
    p2a.setPref = vi.fn(async () => true)
    const { user } = show()
    await go(user, 'Setups and tags')
    expect(screen.getByRole('button', { name: 'Checklist in Log trade: Show it, and warn until every item is ticked' })).toBeInTheDocument()
  })

  it('a choice the server did not keep says so, in words', async () => {
    p2a.styles = true
    p2a.setPref = vi.fn(async () => false)
    const { user } = show()
    await go(user, 'Setups and tags')
    await pick(user, 'Checklist in Log trade', 'Show it')
    expect((await screen.findByText("Couldn't save this choice. Try again.")).getAttribute('role')).toBe('alert')
  })
})
