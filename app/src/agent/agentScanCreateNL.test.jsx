// SC-5 (scan inventory S8): CREATE a saved screen from natural language, end to end — "build me a screen for stocks above
// their 50-day with ADR over 4% and price over $10, call it Swing".
//
// No new action and no phrase reader (#3786 found one more screener action breaks the routing budget): the model composes
// the two it has — screener.run (the conditions on the Screener's OWN catalog fields and operators) then screener.saveAs.
// What this family adds, and these tests pin:
//   (1) the card names the definition it will store in the Screener's own words, order included — never only a count;
//   (2) nothing is written before Apply; Apply POSTs exactly {name, spec};
//   (3) the write is READ BACK: the new row must hold exactly the definition sent, else the member is told what is true
//       (maybe saved / saved but unconfirmed / not as proposed), never "saved" and never "nothing changed" (savedScreenWrite.js);
//   (4) a screen this request tried to run that did NOT run never lets the EARLIER last screen be saved under the new name
//       (a silent wrong write, measured on master before this change);
//   (5) Undo deletes the new screen.
// Every panel case runs through the REAL panel (capability-regression harness) with a scripted model plan. Made-up values.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { replay } from './qa/capabilityRegression/testing/run'
import { savedScreensKind } from './capabilities/savedScreens'
import { _resetScreenerCache, specWordsOf, loadMeta } from './capabilities/screener'
import { CREATE_MAYBE, CREATE_UNCONFIRMED, CREATE_NOT_AS_PROPOSED, CREATE_SAVED_AFTER_ERROR, CREATE_UNCONFIRMED_UNDOABLE, CREATE_SAVED_AFTER_ERROR_UNDOABLE, canonicalSpec } from './capabilities/savedScreenWrite'
import { commitPlan } from './runtime'
import { registerTargetKind } from './capabilities'

const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...args } })
const SAVE = (name) => ({ action: 'screener.saveAs', target: '$savedScreenLibrary', args: { name } })
const esc = (s) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')
// the catalog field "above their 50-day" maps to (the real catalog's pct_vs_sma50, "SMA50 Distance", %) and made-up values
const SMA50 = { key: 'pct_vs_sma50', label: 'SMA50 Distance', type: 'range', unit: '%' }
const seed = { screens: [], fields: [SMA50], rowValues: (i) => ({ pct_vs_sma50: i - 5 }) }
const SWING_RUN = RUN({ filters: [F('pct_vs_sma50', 'gt', 0), F('adr_pct', 'gt', 4), F('price', 'gt', 10)] })
const SWING_SPEC = { filters: [{ key: 'pct_vs_sma50', op: 'gt', min: 0 }, { key: 'adr_pct', op: 'gt', min: 4 }, { key: 'price', op: 'gt', min: 10 }] }

describe('build a screen from words and save it: one plan, a card that shows the spec, written only at Apply, read back', () => {
  it.each([
    'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing',
    'make a scan called Swing: above the 50 day, ADR > 4%, over $10',
    'new screen "Swing" — stocks trading above their 50-day moving average, ADR above 4 percent, price above 10 dollars',
  ])('%s', async (say) => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say, model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] },
      // the screen ran (its matches shown); the save is a card naming the exact definition; NOTHING saved yet
      expect: { proposal: true, screens: { exclude: ['Swing'] },
        proposalSays: ['“Swing”', esc('SMA50 Distance > 0%'), esc('ADR % > 4%'), esc('Price > $10')],
        noCalls: ['^POST /api/screener/saved-screens'] },
      approve: true,
      afterApprove: { receipt: true, screens: { include: ['Swing'] }, reads: ['^POST /api/screener/saved-screens'] },
    }] }, say)
    const row = m.st.screens.find(s => s.name === 'Swing')
    expect(canonicalSpec(row.spec)).toBe(canonicalSpec(SWING_SPEC))                    // exactly the conditions, no paging
  }, 40000)

  it('with an order: the card says it, and the saved definition carries it', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say: 'build a screen for ADR over 4% sorted by 3-month change, call it Swing Momentum',
      model: { disposition: 'propose', ops: [RUN({ filters: [F('adr_pct', 'gt', 4)], sort_field: 'chg_pct_3m', sort_dir: 'desc' }), SAVE('Swing Momentum')] },
      expect: { proposal: true, proposalSays: [esc('ADR % > 4%; sorted by Change 3M, highest first')] },
      approve: true, afterApprove: { screens: { include: ['Swing Momentum'] } },
    }] }, 'order')
    expect(m.st.screens.find(s => s.name === 'Swing Momentum').spec.sort).toEqual({ key: 'chg_pct_3m', dir: 'desc' })
  }, 40000)

  // (5) the header's promise, through the real panel: the member says "undo" and the new screen is deleted again
  it('Undo deletes the new screen', async () => {
    const say = 'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing'
    await replay({ board: 'SCAN', seed, steps: [{
      say, model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] },
      expect: { proposal: true }, approve: true,
      afterApprove: { receipt: true, undoable: true, screens: { include: ['Swing'] } },
    }, {
      say: 'undo',
      expect: { screens: { exclude: ['Swing'] }, reads: ['^DELETE /api/screener/saved-screens/'] },
    }] }, 'undo')
  }, 40000)

  // AUDIT (#3970): the POST answered with the row and the list read-back FAILED — the save is receipted as unconfirmed and
  // stays undoable; the member's "undo" deletes exactly that id (the row is noted in the list as read, so the receipt's
  // landed() check and the Undo's own guard both see it)
  it('POST answered with the row, the read-back failed: the member says "undo" and that screen is deleted', async () => {
    const say = 'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing'
    const m = await replay({ board: 'SCAN', seed, steps: [{
      say, model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] }, expect: { proposal: true },
    }] }, 'readfail undo')
    const real = globalThis.fetch
    let posted = false, failed = 0
    globalThis.fetch = (u, init = {}) => {
      const get = u === '/api/screener/saved-screens' && (init.method || 'GET').toUpperCase() === 'GET'
      if (get && posted && !failed) { failed++; return Promise.resolve(new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })) }
      if (u === '/api/screener/saved-screens' && init.method === 'POST') posted = true
      return real(u, init)
    }
    try {
      fireEvent.click(screen.getAllByRole('button', { name: 'Apply' }).at(-1))
      await m.p.idle()
      expect(failed).toBe(1)                                              // the read-back after the POST did fail
      const id = String(m.st.screens.find(x => x.name === 'Swing')?.id)
      await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent).toMatch(/say “undo” to delete it/))
      await waitFor(() => expect(document.querySelectorAll('[data-undoable="true"]').length).toBeGreaterThan(0))
      await m.say('undo'); await m.p.idle()
      await waitFor(() => expect(m.st.screens.some(x => x.name === 'Swing')).toBe(false))
      expect(m.p.st.calls.some(c => c[0] === 'DELETE' && c[1] === `/api/screener/saved-screens/${id}`)).toBe(true)
    } finally { globalThis.fetch = real }
  }, 40000)

  it('Dismiss: nothing is written', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing',
      model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] },
      expect: { proposal: true }, dismiss: true,
      afterDismiss: { screens: { exclude: ['Swing'] }, noCalls: ['^POST /api/screener/saved-screens'] },
    }] }, 'dismiss')
  }, 40000)

  it('a name already taken is refused before any card; nothing is overwritten', async () => {
    await replay({ board: 'SCAN', seed: { ...seed, screens: [{ id: 7, name: 'Swing', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 9 }] } }] }, steps: [{
      say: 'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing',
      model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] },
      expect: { proposal: false, says: ['already have a saved screen named'], noCalls: ['^POST /api/screener/saved-screens'] },
    }] }, 'taken')
  }, 40000)
})

describe('a screen that did NOT run in this request never lets the earlier one be saved under the new name', () => {
  // measured on master before SC-5: the card offered "Save the last screen (1 filters) as a new screen “Swing”" — the
  // EARLIER ADR screen, under the new request's name
  const earlier = { say: 'find stocks with ADR over 4%', model: { ops: [RUN({ filters: [F('adr_pct', 'gt', 4)] })] }, expect: { says: ['stocks match'] } }
  it('the run is refused (a field the catalog does not have): no card, the reason said, nothing saved', async () => {
    await replay({ board: 'SCAN', seed, steps: [earlier, {
      say: 'build me a screen for stocks with a zorp over 3 and price over $10, call it Swing',
      model: { disposition: 'propose', ops: [RUN({ filters: [F('zorp', 'gt', 3), F('price', 'gt', 10)] }), SAVE('Swing')] },
      expect: { proposal: false, says: ['no field', "didn't run, so I won't save the earlier one"], noCalls: ['^POST /api/screener/saved-screens'] },
    }] }, 'failed run')
  }, 40000)
  it('the same for a SAVED screen that is not there (screener.runSaved answered "couldn\'t find"): no card', async () => {
    await replay({ board: 'SCAN', seed, steps: [earlier, {
      say: 'run my breakout scan and save it as Swing',
      model: { disposition: 'propose', ops: [{ action: 'screener.runSaved', target: '$screener', args: { screen: '99', show: null, as: null } }, SAVE('Swing')] },
      expect: { proposal: false, says: ["didn't run, so I won't save the earlier one"], noCalls: ['^POST /api/screener/saved-screens'] },
    }] }, 'failed runSaved')
  }, 40000)
  it('the run DID run after an earlier screen: the card is the NEW screen, and that is what is saved', async () => {
    const m = await replay({ board: 'SCAN', seed, steps: [earlier, {
      say: 'build me a screen for stocks above their 50-day with ADR over 4% and price over $10, call it Swing',
      model: { disposition: 'propose', ops: [SWING_RUN, SAVE('Swing')] },
      expect: { proposal: true, proposalSays: [esc('Price > $10')] }, approve: true, afterApprove: { screens: { include: ['Swing'] } },
    }] }, 'new run')
    expect(m.st.screens.find(s => s.name === 'Swing').spec.filters).toHaveLength(3)
  }, 40000)
  it('saving the earlier screen in a LATER request (no run in it) still works', async () => {
    await replay({ board: 'SCAN', seed, steps: [earlier, {
      say: 'save that as ADR Four', model: { disposition: 'propose', ops: [SAVE('ADR Four')] },
      expect: { proposal: true, proposalSays: [esc('ADR % > 4%')] }, approve: true, afterApprove: { screens: { include: ['ADR Four'] } },
    }] }, 'later save')
  }, 40000)
})

describe('the read-back (savedScreenWrite.createWithReadBack, through the saved-screens kind)', () => {
  const PATCH = { create: { name: 'Swing', spec: SWING_SPEC, from: 'last' } }
  let list, posts, mode
  beforeEach(() => {
    _resetScreenerCache(); list = []; posts = []; mode = 'ok'
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
      if (url === '/api/screener/saved-screens' && init.method === 'POST') {
        posts.push(JSON.parse(init.body))
        if (mode === 'network') throw new TypeError('Failed to fetch')
        if (mode === 'gateway') return json({}, 504)
        if (mode === 'refused') return json({ detail: 'saved screens are limited' }, 400)
        const body = JSON.parse(init.body)
        if (mode === 'refused-listed') { list = [...list, { id: 54, name: body.name, spec: body.spec }]; return json({ detail: 'saved screens are limited' }, 400) }
        // AUDIT-1 F1: the app COMMITS the row and only then reads it back for the answer — a 500 after the write
        if (mode === 'post500-twice') { list = [...list, { id: 58, name: body.name, spec: body.spec }, { id: 59, name: body.name, spec: body.spec }]; return json({}, 500) }
        if (mode === 'post500-saved' || mode === 'post500-readfail' || mode === 'post501-saved') { list = [...list, { id: 56, name: body.name, spec: body.spec }]; return json({ detail: 'database is locked' }, mode === 'post501-saved' ? 501 : 500) }
        if (mode === 'post500-other') { list = [...list, { id: 57, name: body.name, spec: { filters: [] } }]; return json({}, 500) }
        if (mode === 'post500-none' || mode === 'post501-none') return json({}, mode === 'post501-none' ? 501 : 500)
        if (mode === 'post500-others') { list = [{ id: 3, name: 'Momentum', spec: { filters: [] } }]; return json({}, 500) }
        const row = { id: 55, name: mode === 'renamed' ? `${body.name} (2)` : body.name, spec: mode === 'mangled' ? { filters: body.spec.filters.slice(1) } : body.spec }
        list = [...list, row]
        // AUDIT-2 N2 / N4: the POST answers with a row that is NOT what was sent (another definition / another name)
        if (mode === 'readfail-otherspec') return json({ ...row, spec: { filters: [] } })
        if (mode === 'readfail-othername') return json({ ...row, name: 'Swing (2)' })
        return json(mode === 'noid' || mode === 'readfail-noid' ? {} : row)
      }
      if (url === '/api/screener/saved-screens') {
        if ((mode === 'readfail' || mode.startsWith('readfail-') || mode === 'post500-readfail') && posts.length) return json({}, 500)
        return json({ saved: list, starters: [] })
      }
      return json({})
    })
  })
  afterEach(() => vi.restoreAllMocks())
  const commit = () => savedScreensKind.commit(null, 'screens', PATCH)
  const MAYBE_DIFFERENT = '“Swing” may have been saved — UCT answered with an error, and your screens now hold a “Swing” with a different definition than the one I sent (another edit, or a partial save), so I won\'t offer Undo for it. Open it in the Screener to check.'

  it('stored as sent: the new id, the POST body exactly {name, spec}', async () => {
    const out = await commit()
    expect(out).toEqual({ created: { '#Swing': '55' } })
    expect(posts).toEqual([{ name: 'Swing', spec: SWING_SPEC }])
  })
  it('a POST answered without the row: the new screen is found by its name in the read-back', async () => {
    mode = 'noid'
    expect(await commit()).toEqual({ created: { '#Swing': '55' } })
  })
  it('key order alone never reads as a different definition', () => {
    expect(canonicalSpec({ sort: { dir: 'desc', key: 'x' }, filters: [] })).toBe(canonicalSpec({ filters: [], sort: { key: 'x', dir: 'desc' } }))
    expect(canonicalSpec({ filters: [{ key: 'a', op: 'gt', min: 1 }] })).not.toBe(canonicalSpec({ filters: [{ key: 'a', op: 'gt', min: 2 }] }))
  })
  it.each([
    ['mangled', CREATE_NOT_AS_PROPOSED('Swing'), true],
    ['renamed', CREATE_NOT_AS_PROPOSED('Swing'), true],
    ['readfail-noid', CREATE_UNCONFIRMED('Swing'), true],          // the POST answered without the row: no id, no Undo
    // AUDIT-2 N2 / N4: the POST's row holds another definition / another name and the read-back failed: that row is not
    // the one asked for, so it is never called saved-and-undoable — unconfirmed, no Undo
    ['readfail-otherspec', CREATE_UNCONFIRMED('Swing'), true],
    ['readfail-othername', CREATE_UNCONFIRMED('Swing'), true],
    ['network', CREATE_MAYBE('Swing'), true],
    ['gateway', CREATE_MAYBE('Swing'), true],
    ['refused', 'saved screens are limited', false],
    // AUDIT-1 F1: a 5xx is read back like a gateway answer — the row with that name AND the exact definition → saved, unconfirmed
    ['post500-twice', CREATE_SAVED_AFTER_ERROR('Swing'), true],    // two rows match: which one is this write's is unknown, no Undo
    ['post500-none', 'Saving the screen failed (500)', false],
    ['post501-none', 'Saving the screen failed (501)', false],
    // AUDIT-2 NIT: that name with ANOTHER definition after a 5xx — commit refused the name right before the POST, so the row
    // came after it (this write, partly, or another edit): it MAY have been saved; never "failed"
    ['post500-other', MAYBE_DIFFERENT, true],
    ['post500-others', 'Saving the screen failed (500)', false],   // only OTHER names listed: nothing of this name, failed
    ['post500-readfail', CREATE_MAYBE('Swing'), true],              // the read-back failed too: it MAY have been saved
    // a 4xx is the app's clean refusal, never read back: even with a row of that name and definition already listed
    ['refused-listed', 'saved screens are limited', false],
  ])('%s: the member is told what is true', async (m, message, unreverted) => {
    mode = m
    const err = await commit().then(() => null, e => e)
    expect(err?.message).toBe(message)
    expect(!!err?.unreverted).toBe(unreverted)
  })
  // owner live test 12-05: "saved" with no way back. When the new row's id IS known the save is receipted with its own
  // sentence and stays undoable (the Undo deletes exactly that id)
  it.each([
    ['readfail', CREATE_UNCONFIRMED_UNDOABLE('Swing'), '55'],      // the POST answered with the row; the read-back failed
    ['post500-saved', CREATE_SAVED_AFTER_ERROR_UNDOABLE('Swing'), '56'],
    ['post501-saved', CREATE_SAVED_AFTER_ERROR_UNDOABLE('Swing'), '56'],   // every 5xx, not only a 500
  ])('%s: saved, unconfirmed, and Undo deletes that id', async (m, line, id) => {
    mode = m
    const out = await commit()
    expect(out).toEqual({ created: { '#Swing': id }, lines: [line] })
    expect(savedScreensKind.undoPatch({ patch: PATCH, created: out.created })).toEqual({ id, fromName: 'Swing', remove: true })
    expect(line).not.toMatch(/failed|earlier changes/i)
  })
  it('a failed save adds no "earlier changes" sentence when there were none (only this write could be left)', async () => {
    mode = 'readfail-noid'
    const plan = { plans: [{ kind: 'savedScreens', ref: 'screens', changed: true, patch: PATCH, lines: [], snap: savedScreensKind.read(null, 'screens') }] }
    await (await import('./capabilities/screener')).loadSaved({ force: true })
    plan.plans[0].snap = savedScreensKind.read(null, 'screens')
    const res = await commitPlan({}, plan)
    expect(res.ok).toBe(false)
    expect(res.failed[0].say).toBe(CREATE_UNCONFIRMED('Swing'))
  })
  // AUDIT-2 N3: `saysKept` silences only a FALSE "earlier changes" sentence. An earlier step that could NOT be taken back
  // is still said, after the screen's own sentence
  it('an earlier step that could not be reversed is still said after a saysKept failure', async () => {
    mode = 'readfail-noid'
    const off = registerTargetKind({
      name: 'stickyTest', list: () => [], read: () => ({ label: 'Sticky', v: 1 }), stateOf: (x) => x, patch: () => null,
      commit: async () => true, landed: () => true, undoPatch: () => null, fingerprint: () => 'f',
    })
    try {
      await (await import('./capabilities/screener')).loadSaved({ force: true })
      const plan = { plans: [
        { kind: 'stickyTest', ref: 'x', changed: true, patch: { set: 1 }, lines: ['sticky'], snap: { label: 'Sticky', v: 1 } },
        { kind: 'savedScreens', ref: 'screens', changed: true, patch: PATCH, lines: [], snap: savedScreensKind.read(null, 'screens') },
      ] }
      const res = await commitPlan({}, plan)
      expect(res.ok).toBe(false)
      expect(res.failed[0].say).toBe(`${CREATE_UNCONFIRMED('Swing')} Some earlier changes could not be reversed.`)
    } finally { off() }
  })
  it('F1: after a 500 the list IS read back (a duplicate is never invited by a false "failed"); after a 4xx it is not', async () => {
    mode = 'post500-saved'
    await commit().catch(() => {})
    const reads = () => globalThis.fetch.mock.calls.filter(([u, i = {}]) => u === '/api/screener/saved-screens' && (i.method || 'GET') === 'GET').length
    const after500 = reads()
    expect(CREATE_SAVED_AFTER_ERROR('Swing')).not.toMatch(/failed/i)
    globalThis.fetch.mockClear(); _resetScreenerCache(); mode = 'refused'
    await commit().catch(() => {})
    expect(after500).toBe(reads() + 1)                                 // the 500 adds exactly one read-back; the 4xx none
  })
})

describe('specWordsOf: the definition in the Screener\'s own words', () => {
  beforeEach(async () => {
    _resetScreenerCache()
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }, { key: 'chg_pct_3m', label: 'Change 3M', type: 'range', unit: '%' }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    await loadMeta()
  })
  afterEach(() => vi.restoreAllMocks())
  it('conditions, then the order (or the rank)', () => {
    expect(specWordsOf({ filters: [{ key: 'adr_pct', op: 'gt', min: 4 }], sort: { key: 'chg_pct_3m', dir: 'asc' } })).toBe('ADR % > 4%; sorted by Change 3M, lowest first')
    expect(specWordsOf({ filters: [{ key: 'adr_pct', op: 'gt', min: 4 }] })).toBe('ADR % > 4%')
    expect(specWordsOf({ filters: [], rank: { criteria: [{ key: 'chg_pct_3m', weight: 1 }] } })).toMatch(/^no filters; ranked by Change 3M/)
  })
})
