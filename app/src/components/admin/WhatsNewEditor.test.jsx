// The owner's "What's new" editor (Release 6 spec B8, D4; ruling R6-1). The admin routes are answered here by a small
// stand-in for the server that keeps the weeks and applies each write, so the editor is tested against the reload it
// really does after every tap. Nothing in this file reaches Discord: the stand-in only says what the server would.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SWRConfig } from 'swr'
import WhatsNewEditor, { CARD_ID, WHATS_NEW_ADMIN_URL } from './WhatsNewEditor'
import {
  counter, editorWeeks, lineCount, linesOf, openingWeek, postedLine, publishAsk, publishedLine, weekOption, withEntry,
} from './whatsNewEditorCopy'
import WhatsNewWeek from '../help/WhatsNewWeek'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/WhatsNewEditor.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SRC = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/WhatsNewEditor.jsx'), 'utf8')
const YEAR = new Date().getFullYear()
const THIS = `${YEAR}-12-21`
const LAST = `${YEAR}-12-14`

let db            // what the stand-in server holds: { this_week, discord_ready, weeks }
let calls         // every request: { url, method, body }
let refuse        // (method, url, body) => a response to give instead, or undefined
let discordSays   // what a Discord post "does" when one is asked for: 'posted' | 'failed' | 'unknown'
let nextId

const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
// The server's stamp of a week: its lines as they stand (id, group, text, credit, in order). Any change gives another.
const stampOf = (week) => 's:' + week.entries.map((e) => [e.id, e.grp, e.line, e.credit ? 1 : 0].join('|')).join(';')
const WEEK_CHANGED = 'This week changed since you last read it. Read it again, then publish.'
const findEntry = (id) => { for (const w of db.weeks) { const e = w.entries.find((x) => x.id === id); if (e) return [w, e] } return [] }

function serve(url, init = {}) {
  const u = String(url)
  const method = init.method || 'GET'
  const body = init.body ? JSON.parse(init.body) : undefined
  calls.push({ url: u, method, body })
  const refused = refuse?.(method, u, body)
  if (refused) return refused
  if (method === 'GET' && u === WHATS_NEW_ADMIN_URL) {
    return answer(JSON.parse(JSON.stringify({ ...db, weeks: db.weeks.map((w) => ({ ...w, stamp: stampOf(w) })) })))
  }
  if (method === 'POST' && u === WHATS_NEW_ADMIN_URL + '/entries') {
    let week = db.weeks.find((w) => w.week === body.week)
    if (!week) { week = { week: body.week, label: '', status: 'draft', published_at: null, discord_at: null, entries: [] }; db.weeks.push(week) }
    const entry = { id: 'e' + (nextId += 1), grp: body.grp, line: body.line, credit: body.credit, source: 'owner', ref: '', position: week.entries.length }
    week.entries.push(entry)
    return answer(entry)
  }
  const one = /\/entries\/([^/]+)$/.exec(u)
  if (one && method === 'PATCH') {
    const [, entry] = findEntry(decodeURIComponent(one[1]))
    if (!entry) return answer({ detail: 'Line not found' }, 404)
    Object.assign(entry, body)
    return answer(entry)
  }
  if (one && method === 'DELETE') {
    const [week, entry] = findEntry(decodeURIComponent(one[1]))
    if (!entry) return answer({ detail: 'Line not found' }, 404)
    week.entries = week.entries.filter((e) => e !== entry)
    return answer({ ok: true })
  }
  const act2 = /\/weeks\/([^/]+)\/(publish|discord|unpublish)$/.exec(u)
  if (act2 && method === 'POST') {
    const week = db.weeks.find((w) => w.week === decodeURIComponent(act2[1]))
    if (!week) return answer({ detail: 'Week not found' }, 404)
    const post = () => {
      if (!db.discord_ready) return 'not_set_up'
      if (discordSays === 'posted') week.discord_at = `${YEAR}-12-23 15:00:00`
      return discordSays
    }
    if (act2[2] === 'publish') {
      // only what he read goes out: the stamp he was shown must be the week's stamp now
      if (body?.stamp !== stampOf(week)) return answer({ detail: WEEK_CHANGED }, 409)
      if (!week.entries.length) return answer({ detail: 'Nothing to publish' }, 400)
      week.status = 'published'
      week.published_at = week.published_at || `${YEAR}-12-23 14:00:00`
      const discord = !body?.discord ? 'skipped' : week.discord_at ? 'already' : post()
      return answer({ ok: true, week, discord })
    }
    if (act2[2] === 'discord') {
      if (week.status !== 'published') return answer({ detail: 'Publish the week first' }, 400)
      if (week.discord_at) return answer({ detail: 'Already posted in Discord' }, 409)
      return answer({ discord: post() })
    }
    week.status = 'draft'
    return answer({ ok: true, week })
  }
  return answer({}, 404)
}

beforeEach(() => {
  nextId = 100
  db = {
    this_week: THIS,
    discord_ready: true,
    weeks: [
      { week: THIS, label: 'Week of December 21', status: 'draft', published_at: null, discord_at: null, entries: [
        { id: 'e1', grp: 'new', line: 'Crypto charts open as fast as stock charts.', credit: false, source: 'owner', ref: '', position: 0 },
        { id: 'e2', grp: 'fixed', line: 'The 30 minute chart no longer shows yesterday’s bars after the open.', credit: true, source: 'session', ref: 'R-1042', position: 0 },
        { id: 'e3', grp: 'fixed', line: 'The Fed rate on the Terminal is current again.', credit: false, source: 'session', ref: '', position: 1 },
        { id: 'e4', grp: 'improved', line: 'The Help menu opens faster on a phone.', credit: false, source: 'owner', ref: '', position: 0 },
      ] },
      { week: LAST, label: 'Week of December 14', status: 'published', published_at: `${YEAR}-12-18 15:00:00`, discord_at: `${YEAR}-12-18 15:00:05`, entries: [
        { id: 'p1', grp: 'new', line: 'Report a problem from any page.', credit: false, source: 'owner', ref: '', position: 0 },
      ] },
    ],
  }
  calls = []
  refuse = null
  discordSays = 'posted'
  globalThis.fetch = vi.fn(async (url, init) => serve(url, init))
  window.history.replaceState(null, '', '/admin?section=support')
})
afterEach(() => {
  cleanup()
  delete Element.prototype.scrollIntoView
  vi.restoreAllMocks()
})

const renderEditor = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><WhatsNewEditor /></SWRConfig>,
)
const card = () => document.getElementById(CARD_ID)
const ready = async () => { await waitFor(() => expect(card().querySelector('[data-wn-group]')).toBeTruthy()) }
const group = (key) => card().querySelector(`[data-wn-group="${key}"]`)
const line = (id) => card().querySelector(`[data-wn-entry="${id}"]`)
const idsIn = (key) => Array.from(group(key).querySelectorAll('[data-wn-entry]')).map((li) => li.dataset.wnEntry)
const textsIn = (key) => Array.from(group(key).querySelectorAll('[data-wn-entry] p[id]')).map((p) => p.textContent)
const writes = () => calls.filter((c) => c.method !== 'GET')
const said = (where) => card().querySelector(`[data-wn-said="${where}"]`)
const publishBox = () => card().querySelector('[data-wn-publish]')
const discordBox = () => card().querySelector('[data-wn-discord]')
const weekSelect = () => within(card()).getByLabelText('Week')
const press = (name, within_ = card()) => fireEvent.click(within(within_).getByRole('button', { name }))
const settled = async () => { await waitFor(() => expect(card().getAttribute('aria-busy')).toBeNull()) }

describe('the card', () => {
  it('mounts with no props, is the card "whats-new-editor" titled "What’s new", and says what a line is', async () => {
    renderEditor()
    await ready()
    expect(card().tagName).toBe('SECTION')
    expect(within(card()).getByRole('heading', { level: 2, name: 'What’s new' }).id).toBe(card().getAttribute('aria-labelledby'))
    expect(card()).toHaveTextContent('One plain line per change. Members see a week only after you publish it.')
    expect(calls).toEqual([{ url: '/api/auth/admin/whats-new', method: 'GET', body: undefined }])
  })

  it('"Week" offers this week first and as the default, each week with Draft or Published', async () => {
    renderEditor()
    await ready()
    const options = Array.from(weekSelect().options).map((o) => [o.value, o.textContent])
    expect(options).toEqual([[THIS, 'Week of December 21 · Draft'], [LAST, 'Week of December 14 · Published']])
    expect(weekSelect().value).toBe(THIS)
  })

  // 2026-12-27: a line drafted for a week that is already published goes to the next week (tools/fix_desk "news add"),
  // and the editor still opened on the published week. The waiting line was one list away with nothing saying so.
  describe('the week it opens on', () => {
    const NEXT = `${YEAR}-12-28`
    const WAITING = 'Screener: the filter list keeps its place when you tick a box.'
    const publishThisWeek = () => { db.weeks[0].status = 'published'; db.weeks[0].published_at = `${YEAR}-12-22 15:00:00` }
    const addNextWeek = (lines) => db.weeks.unshift({
      week: NEXT, label: 'Week of December 28', status: 'draft', published_at: null, discord_at: null,
      entries: lines.map((text, i) => ({ id: 'n' + i, grp: 'fixed', line: text, credit: true, source: 'session', ref: 'R-1067', position: i })),
    })

    it('this week is published and a draft week holds a line: it opens on that draft week', async () => {
      publishThisWeek()
      addNextWeek([WAITING])
      renderEditor()
      await ready()
      expect(weekSelect().value).toBe(NEXT)
      expect(weekSelect().selectedOptions[0].textContent).toBe('Week of December 28 · Draft')
      expect(textsIn('fixed')).toEqual([WAITING])
      expect(publishBox().dataset.wnPublish).not.toBe('published')
      // this week is still the first one in the list, and one pick away
      expect(weekSelect().options[0].value).toBe(THIS)
      fireEvent.change(weekSelect(), { target: { value: THIS } })
      expect(weekSelect().value).toBe(THIS)
      expect(publishBox().dataset.wnPublish).toBe('published')
    })

    it('CONTROL: this week is published and no draft week holds a line: it opens on this week', async () => {
      publishThisWeek()
      addNextWeek([])
      renderEditor()
      await ready()
      expect(weekSelect().value).toBe(THIS)
    })

    it('CONTROL: this week is a draft: it opens on this week, whatever another draft week holds', async () => {
      addNextWeek([WAITING])
      renderEditor()
      await ready()
      expect(weekSelect().value).toBe(THIS)
    })

    it('publishing the week he is on does not move him to the other draft week', async () => {
      addNextWeek([WAITING])
      renderEditor()
      await ready()
      press('Publish this week', publishBox())
      press('Publish', publishBox())
      await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
      await settled()
      expect(weekSelect().value).toBe(THIS)
      expect(publishBox().dataset.wnPublish).toBe('published')
    })
  })

  it('this week is offered even when the server sends no row for it, with "No lines yet for this week."', async () => {
    db.weeks = db.weeks.filter((w) => w.week !== THIS)
    renderEditor()
    await ready()
    expect(weekSelect().value).toBe(THIS)
    expect(Array.from(weekSelect().options).map((o) => o.textContent)).toEqual(['Week of December 21 · Draft', 'Week of December 14 · Published'])
    expect(within(card()).getByText('No lines yet for this week.')).toBeTruthy()
    // the three groups are still there to add to, and there is nothing to publish or preview
    expect(Array.from(card().querySelectorAll('[data-wn-group]')).map((g) => g.dataset.wnGroup)).toEqual(['new', 'improved', 'fixed'])
    expect(publishBox()).toBeNull()
    expect(card().querySelector('[data-wn-preview]')).toBeNull()
  })

  it('three groups in order, each headed, each with its lines in position order', async () => {
    renderEditor()
    await ready()
    expect(Array.from(card().querySelectorAll('[data-wn-group] > h3')).map((h) => h.textContent)).toEqual(['New', 'Improved', 'Fixed'])
    expect(idsIn('new')).toEqual(['e1'])
    expect(idsIn('improved')).toEqual(['e4'])
    expect(idsIn('fixed')).toEqual(['e2', 'e3'])
    expect(within(card()).queryByText('No lines yet for this week.')).toBeNull()
  })

  it('each line shows its text, the member\'s-report box, a Group list, Edit and a delete button', async () => {
    renderEditor()
    await ready()
    const li = line('e2')
    expect(li).toHaveTextContent('The 30 minute chart no longer shows yesterday’s bars after the open.')
    expect(within(li).getByRole('checkbox', { name: 'From a member’s report' }).checked).toBe(true)
    expect(within(line('e1')).getByRole('checkbox', { name: 'From a member’s report' }).checked).toBe(false)
    const grp = within(li).getByLabelText('Group')
    expect(grp.value).toBe('fixed')
    expect(Array.from(grp.options).map((o) => o.textContent)).toEqual(['New', 'Improved', 'Fixed'])
    expect(within(li).getByRole('button', { name: 'Edit' })).toBeTruthy()
    const del = within(li).getByRole('button', { name: 'Delete this line' })
    expect(del.querySelector('svg').getAttribute('aria-hidden')).toBe('true')
    // every control of a row says which line it belongs to
    const text = li.querySelector('p[id]')
    for (const el of [grp, del, within(li).getByRole('button', { name: 'Edit' }), within(li).getByRole('checkbox')]) {
      expect(el.getAttribute('aria-describedby')).toBe(text.id)
    }
  })

  it('a line a session drafted carries "Drafted by a session" and its private note; an owner\'s line carries neither', async () => {
    renderEditor()
    await ready()
    expect(line('e2').querySelector('[data-wn-session]').textContent).toBe('Drafted by a session')
    expect(line('e2').querySelector('[data-wn-note]').textContent).toBe('R-1042')
    expect(line('e3').querySelector('[data-wn-session]').textContent).toBe('Drafted by a session')
    expect(line('e3').querySelector('[data-wn-note]')).toBeNull()          // a session line with no note
    expect(line('e1').querySelector('[data-wn-session]')).toBeNull()
    expect(line('e1').querySelector('[data-wn-note]')).toBeNull()
  })

  it('while the lines are on their way: three grey lines and aria-busy; a failure says so with "Try again"', async () => {
    let release
    refuse = () => new Promise((r) => { release = () => r(answer({}, 500)) })
    renderEditor()
    expect(card().querySelectorAll('[data-wn-wait] > span')).toHaveLength(3)
    expect(card().querySelector('[data-wn-wait]').parentElement.getAttribute('aria-busy')).toBe('true')
    await act(async () => { release() })
    const alert = await within(card()).findByRole('alert')
    expect(alert).toHaveTextContent('We couldn’t load what’s new.')
    refuse = null
    press('Try again', alert)
    await ready()
    expect(within(card()).queryByRole('alert')).toBeNull()
  })

  it('an answer that is not the editor\'s shape is read as nothing to show, not a crash', async () => {
    refuse = () => answer([])
    renderEditor()
    await waitFor(() => expect(calls.length).toBe(1))
    await act(async () => {})
    expect(card().querySelector('[data-wn-group]')).toBeNull()
    expect(within(card()).getByRole('heading', { level: 2, name: 'What’s new' })).toBeTruthy()
  })
})

describe('adding a line', () => {
  it('each group has its own box, named for the group, and "Add"', async () => {
    renderEditor()
    await ready()
    for (const [key, name] of [['new', 'Add a line to New'], ['improved', 'Add a line to Improved'], ['fixed', 'Add a line to Fixed']]) {
      const box = within(group(key)).getByRole('textbox', { name })
      expect(box.getAttribute('placeholder')).toBe('Add a line')
      expect(box.maxLength).toBe(160)
      expect(within(group(key)).getByRole('button', { name: 'Add' })).toBeTruthy()
    }
  })

  it('"Add" posts the line to that week and group, uncredited, and the line appears; the box empties and keeps focus', async () => {
    renderEditor()
    await ready()
    const box = within(group('improved')).getByRole('textbox', { name: 'Add a line to Improved' })
    box.focus()
    fireEvent.change(box, { target: { value: '  Alerts load sooner.  ' } })
    press('Add', group('improved'))
    await waitFor(() => expect(textsIn('improved')).toEqual(['The Help menu opens faster on a phone.', 'Alerts load sooner.']))
    expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries', method: 'POST', body: { week: THIS, grp: 'improved', line: 'Alerts load sooner.', credit: false } }])
    await settled()
    expect(box.value).toBe('')
    expect(document.activeElement).toBe(box)
    expect(said('lines').textContent).toBe('Line added.')
  })

  it('Enter in the box adds too', async () => {
    renderEditor()
    await ready()
    const box = within(group('new')).getByRole('textbox', { name: 'Add a line to New' })
    fireEvent.change(box, { target: { value: 'A new screen for gaps.' } })
    fireEvent.submit(box.closest('form'))
    await waitFor(() => expect(textsIn('new')).toEqual(['Crypto charts open as fast as stock charts.', 'A new screen for gaps.']))
    expect(writes()[0].body.grp).toBe('new')
  })

  it('an empty box adds nothing: "Add" is aria-disabled and a press sends nothing', async () => {
    renderEditor()
    await ready()
    const add = within(group('new')).getByRole('button', { name: 'Add' })
    expect(add.getAttribute('aria-disabled')).toBe('true')
    expect(add.disabled).toBe(false)
    fireEvent.click(add)
    fireEvent.change(within(group('new')).getByRole('textbox'), { target: { value: '   ' } })
    fireEvent.submit(group('new').querySelector('form'))
    expect(writes()).toEqual([])
    fireEvent.change(within(group('new')).getByRole('textbox'), { target: { value: 'abc' } })
    expect(add.getAttribute('aria-disabled')).toBeNull()
  })

  it('the box counts once it is near the end: nothing at 119, "120 of 160" at 120', async () => {
    renderEditor()
    await ready()
    const box = within(group('new')).getByRole('textbox')
    fireEvent.change(box, { target: { value: 'x'.repeat(119) } })
    expect(group('new').querySelector('form').textContent).not.toMatch(/of 160/)
    fireEvent.change(box, { target: { value: 'x'.repeat(120) } })
    expect(group('new').querySelector('form')).toHaveTextContent('120 of 160')
  })

  it.each([
    [400, 'A line needs 3 to 160 characters'],
    [400, 'A line cannot carry an address or a mention'],
    [409, 'That week is full'],
  ])('a refusal (%i, "%s") shows the server\'s own sentence, and what he typed stays in the box', async (status, detail) => {
    refuse = (method) => (method === 'POST' ? answer({ detail }, status) : undefined)
    renderEditor()
    await ready()
    const box = within(group('new')).getByRole('textbox')
    fireEvent.change(box, { target: { value: 'ab' } })
    press('Add', group('new'))
    await waitFor(() => expect(said('lines').textContent).toBe(detail))
    expect(said('lines').className).toMatch(/saidBad/)
    expect(box.value).toBe('ab')
    expect(idsIn('new')).toEqual(['e1'])
  })

  it('any other failure: "That didn’t go through. Try again."', async () => {
    refuse = (method) => (method === 'POST' ? answer({ detail: 'Internal Server Error' }, 500) : undefined)
    renderEditor()
    await ready()
    fireEvent.change(within(group('new')).getByRole('textbox'), { target: { value: 'A line that will not save.' } })
    press('Add', group('new'))
    await waitFor(() => expect(said('lines').textContent).toBe('That didn’t go through. Try again.'))
    expect(card().textContent).not.toMatch(/Internal Server Error/)
  })
})

describe('editing a line', () => {
  it('"Edit" turns the line into a box holding its text, with Save, Cancel and the counter; focus is in the box', async () => {
    renderEditor()
    await ready()
    press('Edit', line('e1'))
    const box = within(line('e1')).getByRole('textbox', { name: 'Line' })
    expect(box.value).toBe('Crypto charts open as fast as stock charts.')
    expect(box.maxLength).toBe(160)
    expect(line('e1').querySelector('[data-wn-count]').textContent).toBe('43 of 160')
    expect(within(line('e1')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Save', 'Cancel'])
    await waitFor(() => expect(document.activeElement).toBe(box))
    // the counter follows the typing
    fireEvent.change(box, { target: { value: 'x'.repeat(112) } })
    expect(line('e1').querySelector('[data-wn-count]').textContent).toBe('112 of 160')
  })

  it('"Save" patches the line and shows it; focus returns to that line\'s Edit', async () => {
    renderEditor()
    await ready()
    press('Edit', line('e1'))
    fireEvent.change(within(line('e1')).getByRole('textbox', { name: 'Line' }), { target: { value: ' Crypto charts open at once. ' } })
    press('Save', line('e1'))
    await waitFor(() => expect(textsIn('new')).toEqual(['Crypto charts open at once.']))
    expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries/e1', method: 'PATCH', body: { line: 'Crypto charts open at once.' } }])
    expect(said('lines').textContent).toBe('Line saved.')
    await settled()
    await waitFor(() => expect(document.activeElement).toBe(within(line('e1')).getByRole('button', { name: 'Edit' })))
  })

  it('Enter saves and Escape cancels; "Cancel" sends nothing and puts the old text back', async () => {
    renderEditor()
    await ready()
    press('Edit', line('e4'))
    let box = within(line('e4')).getByRole('textbox', { name: 'Line' })
    fireEvent.change(box, { target: { value: 'Changed my mind.' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(within(line('e4')).queryByRole('textbox')).toBeNull()
    expect(textsIn('improved')).toEqual(['The Help menu opens faster on a phone.'])
    await waitFor(() => expect(document.activeElement).toBe(within(line('e4')).getByRole('button', { name: 'Edit' })))
    press('Edit', line('e4'))
    box = within(line('e4')).getByRole('textbox', { name: 'Line' })
    expect(box.value).toBe('The Help menu opens faster on a phone.')       // not what was typed and cancelled
    press('Cancel', line('e4'))
    expect(writes()).toEqual([])
    press('Edit', line('e4'))
    box = within(line('e4')).getByRole('textbox', { name: 'Line' })
    fireEvent.change(box, { target: { value: 'The Help menu opens at once on a phone.' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(textsIn('improved')).toEqual(['The Help menu opens at once on a phone.']))
    expect(writes()).toHaveLength(1)
  })

  it('saving the same words sends nothing; an emptied box cannot be saved', async () => {
    renderEditor()
    await ready()
    press('Edit', line('e1'))
    press('Save', line('e1'))
    expect(within(line('e1')).queryByRole('textbox')).toBeNull()
    press('Edit', line('e1'))
    fireEvent.change(within(line('e1')).getByRole('textbox', { name: 'Line' }), { target: { value: '   ' } })
    expect(within(line('e1')).getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true')
    press('Save', line('e1'))
    expect(writes()).toEqual([])
    expect(within(line('e1')).getByRole('textbox', { name: 'Line' })).toBeTruthy()
  })

  it('a refusal keeps the box open with what he typed, and shows the server\'s sentence', async () => {
    refuse = (method) => (method === 'PATCH' ? answer({ detail: 'A line cannot carry an address or a mention' }, 400) : undefined)
    renderEditor()
    await ready()
    press('Edit', line('e1'))
    fireEvent.change(within(line('e1')).getByRole('textbox', { name: 'Line' }), { target: { value: 'Ask @everyone about it.' } })
    press('Save', line('e1'))
    await waitFor(() => expect(said('lines').textContent).toBe('A line cannot carry an address or a mention'))
    await settled()
    expect(within(line('e1')).getByRole('textbox', { name: 'Line' }).value).toBe('Ask @everyone about it.')
  })
})

describe('moving, crediting and deleting a line', () => {
  it('the Group list moves the line to that group', async () => {
    renderEditor()
    await ready()
    fireEvent.change(within(line('e1')).getByLabelText('Group'), { target: { value: 'fixed' } })
    await waitFor(() => expect(idsIn('fixed')).toContain('e1'))
    expect(idsIn('new')).toEqual([])
    expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries/e1', method: 'PATCH', body: { grp: 'fixed' } }])
    expect(said('lines').textContent).toBe('Moved to Fixed.')
    await settled()
    await waitFor(() => expect(document.activeElement).toBe(within(line('e1')).getByLabelText('Group')))
    expect(within(line('e1')).getByLabelText('Group').value).toBe('fixed')
  })

  it('the box "From a member\'s report" patches credit on and off', async () => {
    renderEditor()
    await ready()
    fireEvent.click(within(line('e1')).getByRole('checkbox', { name: 'From a member’s report' }))
    await waitFor(() => expect(within(line('e1')).getByRole('checkbox').checked).toBe(true))
    await settled()
    fireEvent.click(within(line('e2')).getByRole('checkbox', { name: 'From a member’s report' }))
    await waitFor(() => expect(within(line('e2')).getByRole('checkbox').checked).toBe(false))
    expect(writes()).toEqual([
      { url: '/api/auth/admin/whats-new/entries/e1', method: 'PATCH', body: { credit: true } },
      { url: '/api/auth/admin/whats-new/entries/e2', method: 'PATCH', body: { credit: false } },
    ])
  })

  it('the delete button deletes that line; focus goes to its group\'s "Add a line" box', async () => {
    renderEditor()
    await ready()
    press('Delete this line', line('e2'))
    await waitFor(() => expect(idsIn('fixed')).toEqual(['e3']))
    expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries/e2', method: 'DELETE', body: undefined }])
    expect(said('lines').textContent).toBe('Line deleted.')
    await settled()
    await waitFor(() => expect(document.activeElement).toBe(within(group('fixed')).getByRole('textbox', { name: 'Add a line to Fixed' })))
  })

  it('a line that is gone on the server says "Line not found" and leaves the page', async () => {
    renderEditor()
    await ready()
    db.weeks[0].entries = db.weeks[0].entries.filter((e) => e.id !== 'e4')     // removed elsewhere
    press('Delete this line', line('e4'))
    await waitFor(() => expect(said('lines').textContent).toBe('Line not found'))
    await waitFor(() => expect(idsIn('improved')).toEqual([]))
  })

  it('while a call is out the buttons are aria-disabled (never natively disabled) and a second tap sends nothing', async () => {
    let release
    refuse = (method) => (method === 'DELETE' ? new Promise((r) => { release = () => r(answer({ ok: true })) }) : undefined)
    renderEditor()
    await ready()
    press('Delete this line', line('e1'))
    await waitFor(() => expect(within(line('e4')).getByRole('button', { name: 'Edit' }).getAttribute('aria-disabled')).toBe('true'))
    expect(card().getAttribute('aria-busy')).toBe('true')
    for (const b of within(card()).getAllByRole('button')) expect(b.disabled).toBe(false)
    press('Delete this line', line('e4'))
    press('Edit', line('e4'))
    fireEvent.click(within(line('e4')).getByRole('checkbox'))
    fireEvent.change(within(line('e4')).getByLabelText('Group'), { target: { value: 'new' } })
    expect(writes()).toHaveLength(1)
    expect(within(line('e4')).queryByRole('textbox')).toBeNull()
    await act(async () => { release() })
    await settled()
  })
})

describe('"What members will see"', () => {
  it('draws the week exactly as the member\'s list draws it: the same component, the same markup', async () => {
    renderEditor()
    await ready()
    const block = within(card()).getByRole('heading', { level: 3, name: 'What members will see' }).parentElement
    const shown = block.querySelector('[data-wn-preview] [data-whats-new-week]')
    // what the member route would send for these lines
    const memberGroups = [
      { key: 'new', label: 'New', items: [{ line: 'Crypto charts open as fast as stock charts.', credit: false }] },
      { key: 'improved', label: 'Improved', items: [{ line: 'The Help menu opens faster on a phone.', credit: false }] },
      { key: 'fixed', label: 'Fixed', items: [
        { line: 'The 30 minute chart no longer shows yesterday’s bars after the open.', credit: true },
        { line: 'The Fed rate on the Terminal is current again.', credit: false },
      ] },
    ]
    const member = render(<WhatsNewWeek label="Week of December 21" groups={memberGroups} level={4} />)
    expect(shown.outerHTML).toBe(member.container.querySelector('[data-whats-new-week]').outerHTML)
    member.unmount()
    // and the same words as the Help menu's own level
    const menu = render(<WhatsNewWeek label="Week of December 21" groups={memberGroups} />)
    expect(shown.textContent).toBe(menu.container.querySelector('[data-whats-new-week]').textContent)
    menu.unmount()
  })

  it('shows the credit tag, never the session tag or the private note', async () => {
    renderEditor()
    await ready()
    const shown = card().querySelector('[data-wn-preview]')
    expect(shown.querySelectorAll('[data-whats-new-credit]')).toHaveLength(1)
    expect(shown.textContent).toContain('from a member’s report')
    expect(shown.textContent).not.toContain('R-1042')
    expect(shown.textContent).not.toContain('Drafted by a session')
  })

  it('follows every change: a line added, moved or deleted shows in the preview', async () => {
    renderEditor()
    await ready()
    const shown = () => Array.from(card().querySelectorAll('[data-wn-preview] [data-whats-new-group]')).map((g) => [g.dataset.whatsNewGroup, g.querySelectorAll('li').length])
    expect(shown()).toEqual([['new', 1], ['improved', 1], ['fixed', 2]])
    fireEvent.change(within(line('e1')).getByLabelText('Group'), { target: { value: 'fixed' } })
    await waitFor(() => expect(shown()).toEqual([['improved', 1], ['fixed', 3]]))      // a group with no lines is left out
    await settled()
    press('Delete this line', line('e4'))
    await waitFor(() => expect(shown()).toEqual([['fixed', 3]]))
  })
})

describe('publishing', () => {
  it('the Discord box is there, named, and never ticked when the editor opens (ruling R6-1)', async () => {
    renderEditor()
    await ready()
    const box = within(publishBox()).getByRole('checkbox', { name: 'Also post it in Discord (the #TSDR room)' })
    expect(box).toBe(discordBox())
    expect(box.checked).toBe(false)
    expect(box.disabled).toBe(false)
    expect(within(publishBox()).queryByText('Discord posting is not set up on this server.')).toBeNull()
  })

  it('a second opening starts unticked again, and so does another week', async () => {
    const first = renderEditor()
    await ready()
    fireEvent.click(discordBox())
    expect(discordBox().checked).toBe(true)
    first.unmount()
    renderEditor()
    await ready()
    expect(discordBox().checked).toBe(false)
    // tick, go to another week and come back: unticked
    fireEvent.click(discordBox())
    fireEvent.change(weekSelect(), { target: { value: LAST } })
    fireEvent.change(weekSelect(), { target: { value: THIS } })
    expect(discordBox().checked).toBe(false)
  })

  it('no webhook on the server: the box is disabled, unticked, and says why', async () => {
    db.discord_ready = false
    renderEditor()
    await ready()
    expect(discordBox().disabled).toBe(true)
    expect(discordBox().checked).toBe(false)
    const why = document.getElementById(discordBox().getAttribute('aria-describedby'))
    expect(why.textContent).toBe('Discord posting is not set up on this server.')
    fireEvent.click(discordBox())
    expect(discordBox().checked).toBe(false)
  })

  it('"Publish this week" sends nothing: it asks in place, "Publish 4 lines to every member?", with Publish and Cancel', async () => {
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    const ask = within(publishBox()).getByRole('group')
    expect(ask).toHaveTextContent('Publish 4 lines to every member?')
    expect(ask.getAttribute('aria-labelledby')).toBe(ask.querySelector('[data-wn-ask]').id)
    expect(within(ask).getAllByRole('button').map((b) => b.textContent)).toEqual(['Publish', 'Cancel'])
    expect(within(publishBox()).queryByRole('button', { name: 'Publish this week' })).toBeNull()
    expect(writes()).toEqual([])
    // focus is on the question, not on the button that says yes
    await waitFor(() => expect(document.activeElement).toBe(ask.querySelector('[data-wn-ask]')))
  })

  it('with the box ticked the question names Discord; unticking it again takes Discord out of the question', async () => {
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 4 lines to every member and post them in Discord?')
    fireEvent.click(discordBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 4 lines to every member?')
    expect(within(publishBox()).getByRole('group').textContent).not.toMatch(/Discord/)
  })

  it('"Cancel" sends nothing and brings "Publish this week" back with focus on it', async () => {
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Cancel', publishBox())
    expect(writes()).toEqual([])
    const again = within(publishBox()).getByRole('button', { name: 'Publish this week' })
    await waitFor(() => expect(document.activeElement).toBe(again))
  })

  it('unticked: "Publish" posts { discord: false } and says "Published. Members see it now."', async () => {
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
    expect(writes()).toEqual([{ url: `/api/auth/admin/whats-new/weeks/${THIS}/publish`, method: 'POST', body: { discord: false, stamp: stampOf(db.weeks[0]) } }])
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('published')
    expect(weekSelect().selectedOptions[0].textContent).toBe('Week of December 21 · Published')
    expect(db.weeks[0].discord_at).toBeNull()                          // nothing was posted
    await waitFor(() => expect(document.activeElement).toBe(publishBox()))
  })

  it('ticked: "Publish" posts { discord: true } and says "Published and posted in Discord."', async () => {
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published and posted in Discord.'))
    expect(writes()).toEqual([{ url: `/api/auth/admin/whats-new/weeks/${THIS}/publish`, method: 'POST', body: { discord: true, stamp: stampOf(db.weeks[0]) } }])
    await settled()
    expect(publishBox().querySelector('[data-wn-posted]').textContent).toBe('Posted in Discord on December 23.')
    expect(within(publishBox()).queryByRole('button', { name: 'Try the Discord post again' })).toBeNull()
  })

  it('Discord did not take it: the week is still published, the sentence says so, and "Try the Discord post again" posts only the Discord route', async () => {
    discordSays = 'failed'
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Discord did not take the post.'))
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('published')
    const retry = within(publishBox()).getByRole('button', { name: 'Try the Discord post again' })
    // it fails again: same sentence, the button stays
    fireEvent.click(retry)
    await waitFor(() => expect(writes()).toHaveLength(2))
    await settled()
    expect(said('publish').textContent).toBe('Published. Discord did not take the post.')
    expect(within(publishBox()).getByRole('button', { name: 'Try the Discord post again' })).toBeTruthy()
    // then it goes
    discordSays = 'posted'
    press('Try the Discord post again', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published and posted in Discord.'))
    await settled()
    expect(writes().map((c) => [c.method, c.url, c.body])).toEqual([
      ['POST', `/api/auth/admin/whats-new/weeks/${THIS}/publish`, { discord: true, stamp: stampOf(db.weeks[0]) }],
      ['POST', `/api/auth/admin/whats-new/weeks/${THIS}/discord`, undefined],
      ['POST', `/api/auth/admin/whats-new/weeks/${THIS}/discord`, undefined],
    ])
    expect(within(publishBox()).queryByRole('button', { name: 'Try the Discord post again' })).toBeNull()
    expect(publishBox().querySelector('[data-wn-posted]').textContent).toBe('Posted in Discord on December 23.')
  })

  it('a published week that was never tried in Discord offers no Discord button', async () => {
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(publishBox().dataset.wnPublish).toBe('published'))
    await settled()
    expect(within(publishBox()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Unpublish'])
    expect(discordBox()).toBeNull()
  })

  it('one line: "Publish 1 line to every member?" and "...and post it in Discord?"', async () => {
    db.weeks[0].entries = db.weeks[0].entries.slice(0, 1)
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 1 line to every member?')
    fireEvent.click(discordBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 1 line to every member and post it in Discord?')
  })

  it('the tick does not survive a publish: the next week he opens is unticked', async () => {
    db.weeks.push({ week: `${YEAR}-12-07`, label: 'Week of December 7', status: 'draft', published_at: null, discord_at: null, entries: [
      { id: 'o1', grp: 'new', line: 'An older draft line.', credit: false, source: 'owner', ref: '', position: 0 },
    ] })
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(publishBox().dataset.wnPublish).toBe('published'))
    await settled()
    fireEvent.change(weekSelect(), { target: { value: `${YEAR}-12-07` } })
    expect(discordBox().checked).toBe(false)
    press('Publish this week', publishBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 1 line to every member?')
  })

  it.each([
    [400, 'Nothing to publish'],
    [403, 'The smoke account cannot publish'],
    [404, 'Week not found'],
  ])('a refusal (%i) shows the server\'s own sentence and the week stays a draft', async (status, detail) => {
    refuse = (method, url) => (method === 'POST' && url.endsWith('/publish') ? answer({ detail }, status) : undefined)
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe(detail))
    expect(said('publish').className).toMatch(/saidBad/)
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('draft')
  })

  it('"Already posted in Discord" on a second try is said in the server\'s words', async () => {
    discordSays = 'failed'
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(within(publishBox()).queryByRole('button', { name: 'Try the Discord post again' })).toBeTruthy())
    await settled()
    refuse = (method, url) => (method === 'POST' && url.endsWith('/discord') ? answer({ detail: 'Already posted in Discord' }, 409) : undefined)
    press('Try the Discord post again', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Already posted in Discord'))
  })

  it('any other failure: "That didn’t go through. Try again.", and the question stays so he can', async () => {
    refuse = (method, url) => (method === 'POST' && url.endsWith('/publish') ? answer({ detail: 'Bad Gateway' }, 502) : undefined)
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('That didn’t go through. Try again.'))
    await settled()
    expect(card().textContent).not.toMatch(/Bad Gateway/)
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 4 lines to every member?')
    refuse = null
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
  })

  it('opening the editor, ticking the box and asking the question send nothing at all', async () => {
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    press('Publish this week', publishBox())
    press('Cancel', publishBox())
    fireEvent.change(weekSelect(), { target: { value: LAST } })
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  })
})


describe('only what he read is published (the stamp)', () => {
  const PUBLISH_URL = `/api/auth/admin/whats-new/weeks/${THIS}/publish`
  // The editor has read four lines. A session then drafts a fifth, and he presses Publish on what his screen holds.
  const refusedOnce = async () => {
    renderEditor()
    await ready()
    const shown = stampOf(db.weeks[0])
    db.weeks[0].entries.push({ id: 's9', grp: 'new', line: 'A line he has not read.', credit: false, source: 'session', ref: '', position: 5 })
    press('Publish this week', publishBox())
    const asked = within(publishBox()).getByRole('group').querySelector('[data-wn-ask]').textContent
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe(WEEK_CHANGED))
    await settled()
    return { shown, asked }
  }

  it('the question counts the list on screen, and "Publish" sends the stamp of that list', async () => {
    const { shown, asked } = await refusedOnce()
    expect(asked).toBe('Publish 4 lines to every member?')
    expect(writes()).toEqual([{ url: PUBLISH_URL, method: 'POST', body: { discord: false, stamp: shown } }])
    expect(db.weeks[0].status).toBe('draft')                            // nothing went out
  })

  it('refused with 409: the sentence shows, the question is closed, and the week is read again', async () => {
    await refusedOnce()
    expect(within(publishBox()).queryByRole('group')).toBeNull()
    expect(within(publishBox()).getByRole('button', { name: 'Publish this week' })).toBeTruthy()
    expect(line('s9')).toBeTruthy()                                     // the line he had not read is on screen now
    expect(publishBox().dataset.wnPublish).toBe('draft')
    await waitFor(() => expect(document.activeElement).toBe(publishBox()))
  })

  it('he starts over from what is really there: the question says 5 lines, and that publish goes through', async () => {
    await refusedOnce()
    press('Publish this week', publishBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 5 lines to every member?')
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
    expect(writes()[1]).toEqual({ url: PUBLISH_URL, method: 'POST', body: { discord: false, stamp: stampOf(db.weeks[0]) } })
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('published')
  })

  it('after a change of his own the list is read again, so the stamp sent is the new list\'s', async () => {
    renderEditor()
    await ready()
    const before = stampOf(db.weeks[0])
    press('Delete this line', line('e4'))
    await waitFor(() => expect(idsIn('improved')).toEqual([]))
    await settled()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
    const sent = writes()[1].body.stamp
    expect(sent).toBe(stampOf(db.weeks[0]))
    expect(sent).not.toBe(before)
  })

  it('after a tick of his own the card stays busy until the list is read again, so the stamp is never behind the list', async () => {
    renderEditor()
    await ready()
    const before = stampOf(db.weeks[0])
    // the read that follows his tick is slow: it is answered only when the test lets it go
    let letGo
    const slow = new Promise((resolve) => { letGo = resolve })
    const read = () => answer(JSON.parse(JSON.stringify({ ...db, weeks: db.weeks.map((w) => ({ ...w, stamp: stampOf(w) })) })))
    refuse = (method) => (method === 'GET' ? slow.then(read) : undefined)
    const box = line('e4').querySelector('[data-wn-part="credit"]')
    fireEvent.click(box)
    await waitFor(() => expect(line('e4').querySelector('[data-wn-part="credit"]').checked).toBe(true))   // his tick shows at once
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
    // the list on screen is ahead of its stamp, so nothing can be asked or published yet
    press('Publish this week', publishBox())
    const seen = { busy: card().getAttribute('aria-busy'), asked: within(publishBox()).queryByRole('group') !== null }
    letGo()
    await settled()
    expect(seen).toEqual({ busy: 'true', asked: false })
    refuse = null
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now.'))
    const sent = writes().find((w) => w.url === PUBLISH_URL).body.stamp
    expect(sent).toBe(stampOf(db.weeks[0]))
    expect(sent).not.toBe(before)
  })

  it('a refusal that is not 409 leaves the question where it is', async () => {
    refuse = (method, u) => (method === 'POST' && u.endsWith('/publish') ? answer({ detail: 'The smoke account cannot publish' }, 403) : undefined)
    renderEditor()
    await ready()
    press('Publish this week', publishBox())
    press('Publish', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('The smoke account cannot publish'))
    await settled()
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 4 lines to every member?')
  })
})

describe('Discord gave no answer, or nothing was posted though he ticked the box (findings 4 and 5)', () => {
  const UNKNOWN = 'Published. Discord did not answer, so the post may or may not be there. Check the room before you try again.'
  const tickAndPublish = async (meanwhile) => {
    renderEditor()
    await ready()
    fireEvent.click(discordBox())
    meanwhile?.()                                                       // what happens on the server after he read
    press('Publish this week', publishBox())
    press('Publish', publishBox())
  }

  it('no answer from Discord: it says the post may or may not be there, and "Try the Discord post again" stays', async () => {
    discordSays = 'unknown'
    await tickAndPublish()
    await waitFor(() => expect(said('publish').textContent).toBe(UNKNOWN))
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('published')
    expect(within(publishBox()).getByRole('button', { name: 'Try the Discord post again' })).toBeTruthy()
  })

  it('trying again with no answer says the same and keeps the button; then the post goes', async () => {
    discordSays = 'failed'
    await tickAndPublish()
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Discord did not take the post.'))
    await settled()
    discordSays = 'unknown'
    press('Try the Discord post again', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe(UNKNOWN))
    await settled()
    expect(within(publishBox()).getByRole('button', { name: 'Try the Discord post again' })).toBeTruthy()
    discordSays = 'posted'
    press('Try the Discord post again', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Published and posted in Discord.'))
    await settled()
    expect(within(publishBox()).queryByRole('button', { name: 'Try the Discord post again' })).toBeNull()
  })

  it('he ticked the box and the server can no longer post: it says nothing was posted there', async () => {
    await tickAndPublish(() => { db.discord_ready = false })
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now. Discord posting is not set up, so nothing was posted there.'))
    expect(writes()[0].body.discord).toBe(true)
  })

  it('he ticked the box and the week was posted meanwhile: it says it was not posted again', async () => {
    await tickAndPublish(() => { db.weeks[0].discord_at = `${YEAR}-12-22 15:00:00` })
    await waitFor(() => expect(said('publish').textContent).toBe('Published. Members see it now. This week was already posted in Discord, so it was not posted again.'))
    expect(writes()[0].body.discord).toBe(true)
  })
})

describe('a published week', () => {
  const openLast = async () => {
    renderEditor()
    await ready()
    fireEvent.change(weekSelect(), { target: { value: LAST } })
    await waitFor(() => expect(publishBox().dataset.wnPublish).toBe('published'))
  }

  describe('deleting one of its lines asks first (members stop seeing it at once)', () => {
    const ASK = 'Delete this line? Members stop seeing it at once.'
    const askToDelete = async () => {
      await openLast()
      press('Delete this line', line('p1'))
    }
    const question = () => within(line('p1')).getByRole('group')

    it('the delete button sends nothing: it asks in place, with Delete and Cancel, and focus is on the question', async () => {
      await askToDelete()
      expect(question()).toHaveTextContent(ASK)
      expect(question().getAttribute('aria-labelledby')).toBe(question().querySelector('[data-wn-delete-ask]').id)
      expect(within(question()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Delete', 'Cancel'])
      expect(writes()).toEqual([])
      expect(db.weeks[1].entries.map((e) => e.id)).toEqual(['p1'])
      await waitFor(() => expect(document.activeElement).toBe(question().querySelector('[data-wn-delete-ask]')))
    })

    it('"Cancel" sends nothing and puts focus back on the line\'s delete button', async () => {
      await askToDelete()
      press('Cancel', line('p1'))
      expect(writes()).toEqual([])
      expect(within(line('p1')).queryByRole('group')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(within(line('p1')).getByRole('button', { name: 'Delete this line' })))
    })

    it('Escape on the question does what Cancel does, and goes no further', async () => {
      await askToDelete()
      const onPage = vi.fn()
      document.addEventListener('keydown', onPage)
      try {
        fireEvent.keyDown(question().querySelector('[data-wn-delete-ask]'), { key: 'Escape' })
      } finally {
        document.removeEventListener('keydown', onPage)
      }
      expect(onPage).not.toHaveBeenCalled()
      expect(writes()).toEqual([])
      expect(within(line('p1')).queryByRole('group')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(within(line('p1')).getByRole('button', { name: 'Delete this line' })))
    })

    it('"Delete" deletes the line, says "Line deleted." and moves focus to the group\'s "Add a line" box', async () => {
      await askToDelete()
      press('Delete', line('p1'))
      await waitFor(() => expect(idsIn('new')).toEqual([]))
      expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries/p1', method: 'DELETE', body: undefined }])
      expect(said('lines').textContent).toBe('Line deleted.')
      await settled()
      await waitFor(() => expect(document.activeElement).toBe(within(group('new')).getByRole('textbox', { name: 'Add a line to New' })))
    })

    it('choosing another week closes the question, and a draft week still deletes at once', async () => {
      await askToDelete()
      fireEvent.change(weekSelect(), { target: { value: THIS } })
      await waitFor(() => expect(publishBox().dataset.wnPublish).toBe('draft'))
      expect(card().querySelector('[data-wn-delete-ask]')).toBeNull()
      press('Delete this line', line('e4'))
      await waitFor(() => expect(idsIn('improved')).toEqual([]))
      expect(writes()).toEqual([{ url: '/api/auth/admin/whats-new/entries/e4', method: 'DELETE', body: undefined }])
    })
  })

  it('says it is published and when it went to Discord, and offers "Unpublish" and no Discord box', async () => {
    await openLast()
    expect(publishBox()).toHaveTextContent('This week is published: changes show to members at once.')
    expect(publishBox().querySelector('[data-wn-posted]').textContent).toBe('Posted in Discord on December 18.')
    expect(within(publishBox()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Unpublish'])
    expect(discordBox()).toBeNull()
    expect(idsIn('new')).toEqual(['p1'])                                // its lines can still be changed
  })

  it('"Unpublish" asks "Hide this week from members? A Discord post stays." with Hide and Cancel, and sends nothing yet', async () => {
    await openLast()
    press('Unpublish', publishBox())
    const ask = within(publishBox()).getByRole('group')
    expect(ask).toHaveTextContent('Hide this week from members? A Discord post stays.')
    expect(within(ask).getAllByRole('button').map((b) => b.textContent)).toEqual(['Hide', 'Cancel'])
    expect(writes()).toEqual([])
    press('Cancel', publishBox())
    expect(writes()).toEqual([])
    await waitFor(() => expect(document.activeElement).toBe(within(publishBox()).getByRole('button', { name: 'Unpublish' })))
  })

  it('"Hide" posts the unpublish route; the week is a draft again and, already in Discord, is never offered the box', async () => {
    await openLast()
    press('Unpublish', publishBox())
    press('Hide', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('Hidden from members.'))
    expect(writes()).toEqual([{ url: `/api/auth/admin/whats-new/weeks/${LAST}/unpublish`, method: 'POST', body: undefined }])
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('draft')
    expect(weekSelect().selectedOptions[0].textContent).toBe('Week of December 14 · Draft')
    expect(publishBox().querySelector('[data-wn-posted]').textContent).toBe('Posted in Discord on December 18.')
    expect(discordBox()).toBeNull()
    // publishing it again never asks for a second Discord post
    press('Publish this week', publishBox())
    expect(within(publishBox()).getByRole('group')).toHaveTextContent('Publish 1 line to every member?')
    press('Publish', publishBox())
    await waitFor(() => expect(writes()).toHaveLength(2))
    expect(writes()[1].body).toEqual({ discord: false, stamp: stampOf(db.weeks[1]) })
  })

  it('a refusal to unpublish shows the server\'s sentence', async () => {
    refuse = (method, url) => (method === 'POST' && url.endsWith('/unpublish') ? answer({ detail: 'The smoke account cannot publish' }, 403) : undefined)
    await openLast()
    press('Unpublish', publishBox())
    press('Hide', publishBox())
    await waitFor(() => expect(said('publish').textContent).toBe('The smoke account cannot publish'))
    await settled()
    expect(publishBox().dataset.wnPublish).toBe('published')
  })
})

describe('the digest link (#whats-new-editor)', () => {
  it('scrolls the card into view when the address ends in #whats-new-editor, and not on another', async () => {
    const scrolled = []
    Element.prototype.scrollIntoView = function scrollIntoView(o) { scrolled.push([this.id, o?.block]) }
    window.history.replaceState(null, '', '/admin?section=support#from-discord')
    const first = renderEditor()
    await ready()
    expect(scrolled).toEqual([])
    first.unmount()
    window.history.replaceState(null, '', '/admin?section=support#whats-new-editor')
    renderEditor()
    await ready()
    expect(scrolled.length).toBeGreaterThanOrEqual(2)
    expect(scrolled.every(([id, block]) => id === 'whats-new-editor' && block === 'start')).toBe(true)
  })
})

describe('the words and their shaping (whatsNewEditorCopy.js)', () => {
  it('openingWeek: this week, unless it is published and a draft week holds lines (then the first such week)', () => {
    const wk = (week, status, n) => ({ week, status, entries: Array.from({ length: n }, (_, i) => ({ id: week + i, grp: 'new', line: 'x', position: i })) })
    expect(openingWeek([])).toBeNull()
    expect(openingWeek(undefined)).toBeNull()
    expect(openingWeek([wk('a', 'draft', 0), wk('b', 'draft', 2)]).week).toBe('a')
    expect(openingWeek([wk('a', 'published', 1), wk('b', 'published', 2)]).week).toBe('a')
    expect(openingWeek([wk('a', 'published', 1), wk('b', 'draft', 0)]).week).toBe('a')
    expect(openingWeek([wk('a', 'published', 1), wk('b', 'draft', 0), wk('c', 'draft', 2), wk('d', 'draft', 1)]).week).toBe('c')
  })

  it('the question, by how many lines and whether Discord rides along', () => {
    expect(publishAsk(6)).toBe('Publish 6 lines to every member?')
    expect(publishAsk(6, true)).toBe('Publish 6 lines to every member and post them in Discord?')
    expect(publishAsk(1)).toBe('Publish 1 line to every member?')
    expect(publishAsk(1, true)).toBe('Publish 1 line to every member and post it in Discord?')
  })

  it.each([
    ['skipped', 'Published. Members see it now.'],
    [undefined, 'Published. Members see it now.'],
    ['posted', 'Published and posted in Discord.'],
    ['failed', 'Published. Discord did not take the post.'],
    // Discord gave no answer: the post may be there, so it is never called failed (review finding 4)
    ['unknown', 'Published. Discord did not answer, so the post may or may not be there. Check the room before you try again.'],
    // he ticked the box and nothing was posted: the sentence says why (review finding 5)
    ['not_set_up', 'Published. Members see it now. Discord posting is not set up, so nothing was posted there.'],
    ['already', 'Published. Members see it now. This week was already posted in Discord, so it was not posted again.'],
  ])('what a publish did when the server said %s about Discord', (discord, sentence) => {
    expect(publishedLine(discord)).toBe(sentence)
  })

  it('the counter and the week\'s name in the list', () => {
    expect(counter(112)).toBe('112 of 160')
    expect(counter(0)).toBe('0 of 160')
    expect(weekOption({ week: '2026-12-21', status: 'draft' }, 2026)).toBe('Week of December 21 · Draft')
    expect(weekOption({ week: '2026-12-21', status: 'published' }, 2026)).toBe('Week of December 21 · Published')
    expect(weekOption({ week: '2025-12-22', status: 'published' }, 2026)).toBe('Week of December 22, 2025 · Published')
    expect(weekOption({ week: '2026-12-21', status: 'anything else' }, 2026)).toBe('Week of December 21 · Draft')
  })

  it('"Posted in Discord on December 23." from the server\'s stamp; nothing when it was not posted', () => {
    expect(postedLine('2026-12-23 15:00:00', 2026)).toBe('Posted in Discord on December 23.')
    expect(postedLine('2025-12-23 15:00:00', 2026)).toBe('Posted in Discord on December 23, 2025.')
    expect(postedLine(null, 2026)).toBe('')
    expect(postedLine('', 2026)).toBe('')
    expect(postedLine('not a stamp', 2026)).toBe('')
  })

  it('the weeks: this week first and always; each week once; only lines that are lines', () => {
    const weeks = editorWeeks({ this_week: '2026-12-21', weeks: [
      { week: '2026-12-14', status: 'published', entries: [{ id: 1, grp: 'new', line: 'a' }, null, { id: 'x' }, { line: 'no id' }] },
      { week: '2026-12-21', status: 'draft', entries: 'nope' },
      { week: '2026-12-14', status: 'draft', entries: [] },
      { status: 'draft' },
    ] })
    expect(weeks.map((w) => [w.week, w.status, w.entries.length])).toEqual([['2026-12-21', 'draft', 0], ['2026-12-14', 'published', 1]])
    expect(weeks[1].entries[0].id).toBe('1')
    expect(editorWeeks({ this_week: '2026-12-21', weeks: [] }).map((w) => w.week)).toEqual(['2026-12-21'])
    expect(editorWeeks(null)).toEqual([])
    expect(editorWeeks([])).toEqual([])
  })

  it('a group\'s lines are in position order, ties as the server sent them; the count is the lines members would get', () => {
    const week = { entries: [
      { id: 'a', grp: 'new', line: 'second', position: 2 },
      { id: 'b', grp: 'new', line: 'first', position: 1 },
      { id: 'c', grp: 'new', line: 'tie', position: 2 },
      { id: 'd', grp: 'fixed', line: 'other', position: 0 },
      { id: 'e', grp: 'elsewhere', line: 'not shown', position: 0 },
    ] }
    expect(linesOf(week, 'new').map((e) => e.id)).toEqual(['b', 'a', 'c'])
    expect(linesOf(week, 'improved')).toEqual([])
    expect(lineCount(week)).toBe(4)
    expect(lineCount(null)).toBe(0)
  })

  it('a write\'s answer replaces that one line in what is on screen, and nothing else', () => {
    const before = { this_week: 'w', weeks: [{ week: 'w', entries: [{ id: 'a', grp: 'new', line: 'x', credit: false }, { id: 'b', grp: 'new', line: 'y' }] }, { week: 'v', entries: [] }] }
    const after = withEntry(before, { id: 'a', grp: 'fixed', line: 'x', credit: true })
    expect(after.weeks[0].entries).toEqual([{ id: 'a', grp: 'fixed', line: 'x', credit: true }, { id: 'b', grp: 'new', line: 'y' }])
    expect(after.weeks[1]).toBe(before.weeks[1])
    expect(before.weeks[0].entries[0].grp).toBe('new')                 // the old answer is not changed in place
    expect(withEntry(before, { ok: true })).toBe(before)
    expect(withEntry(undefined, { id: 'a', line: 'x' })).toBeUndefined()
  })
})

describe('how it is built', () => {
  it('no word on the card calls anything a ticket, resolved or in progress, and there are no long dashes', () => {
    const copy = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/whatsNewEditorCopy.js'), 'utf8')
    const strings = Array.from(copy.matchAll(/'([^'\n]*)'/g)).map((m) => m[1]).filter((t) => /[A-Za-z]{3}/.test(t) && !t.startsWith('.'))
    expect(strings.length).toBeGreaterThan(20)
    for (const t of strings) {
      expect(t).not.toMatch(/ticket|resolved|in progress/i)
      expect(t).not.toMatch(/[—–]/)
    }
  })

  it('no gold and no green; breakpoints are 640 and 1024 only; the preview is the Help menu\'s graphite', () => {
    expect(CSS).not.toMatch(/--ut-gold|--set-good|--gain|#3fbf9a/i)
    const widths = Array.from(CSS.matchAll(/@media[^{]*?(?:max|min)-width:\s*(\d+)px/g)).map((m) => Number(m[1]))
    expect(Array.from(new Set(widths)).sort((a, b) => a - b)).toEqual([640, 1024])
    expect(CSS).toMatch(/\.preview\s*\{[^}]*max-width:\s*340px[^}]*background:\s*var\(--signature-panel\)/)
  })

  it('every control is a 44 px target at 1024 and narrower, and a box you type in is 16 px there', () => {
    const at = CSS.indexOf('@media (max-width: 1024px)')
    const block = CSS.slice(at, CSS.indexOf('@media (max-width: 640px)'))
    expect(block).toMatch(/\.btn, \.btnPrimary, \.quiet, \.iconBtn, \.check\s*\{[^}]*min-height:\s*var\(--tap-min, 44px\)/)
    expect(block).toMatch(/\.btnBad\s*\{[^}]*min-height:\s*var\(--tap-min, 44px\)/)   // the yes of "Delete this line?"
    expect(block).toMatch(/\.iconBtn\s*\{[^}]*min-width:\s*var\(--tap-min, 44px\)/)
    expect(block).toMatch(/\.select, \.addBox\s*\{[^}]*min-height:\s*var\(--tap-min, 44px\)[^}]*font-size:\s*16px/)
    expect(block).toMatch(/\.box\s*\{[^}]*font-size:\s*16px/)
  })

  it('listens for no key at the document, never tests the user agent, and nothing publishes when it mounts', () => {
    expect(SRC).not.toMatch(/addEventListener\(\s*['"]key/)
    expect(SRC).not.toMatch(/userAgent|iPhone|iPad|Android/)
    // the three routes that reach members are called from one place each, a function a button's press runs
    expect((SRC.match(/weekUrl\('publish'\)/g) || []).length).toBe(1)
    expect((SRC.match(/weekUrl\('discord'\)/g) || []).length).toBe(1)
    expect((SRC.match(/weekUrl\('unpublish'\)/g) || []).length).toBe(1)
    expect(SRC).toMatch(/const \[tick, setTick\] = useState\(false\)/)
    expect(SRC).not.toMatch(/localStorage|sessionStorage|setPref/)        // the tick is kept nowhere
  })
})
