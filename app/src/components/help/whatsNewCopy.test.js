// The words of the weekly "What's new" and the shape of a week (Release 6 spec B6).
import { describe, expect, it } from 'vitest'
import * as copy from './whatsNewCopy'
import {
  BACK_NAME, CLOSE_NAME, CREDIT_TAG, EMPTY_LINE, FAILED_LINE, FOOT_ASK, FOOT_REPORT, RETRY_LABEL, WEEKS_MAX, WHATS_NEW_GROUPS,
  WHATS_NEW_TITLE, WHATS_NEW_UNREAD_NAME, cleanGroups, cleanWeeks, groupsFromEntries, longDate, weekHeading, whatsNewRowName,
} from './whatsNewCopy'
import { KIND_COPY } from './reportCopy'

describe('the words a member reads', () => {
  it('are the spec\'s, with the house\'s typographic apostrophes', () => {
    expect(WHATS_NEW_TITLE).toBe('What’s new')
    expect(WHATS_NEW_UNREAD_NAME).toBe('What’s new, new since you last looked')
    expect(BACK_NAME).toBe('Back to Help')
    expect(CLOSE_NAME).toBe('Close')
    expect(CREDIT_TAG).toBe('from a member’s report')
    expect(FOOT_ASK).toBe('Something missing or broken?')
    expect(FOOT_REPORT).toBe('Report a problem')
    expect(EMPTY_LINE).toBe('Nothing new yet.')
    expect(FAILED_LINE).toBe('We couldn’t load what’s new.')
    expect(RETRY_LABEL).toBe('Try again')
  })

  it('the foot\'s button says what the Help menu\'s own row says', () => {
    expect(FOOT_REPORT).toBe(KIND_COPY.problem.title)
  })

  it('the row is named for what is unread, and plainly otherwise', () => {
    expect(whatsNewRowName(true)).toBe('What’s new, new since you last looked')
    expect(whatsNewRowName(false)).toBe('What’s new')
    expect(whatsNewRowName(undefined)).toBe('What’s new')
  })

  it('the three groups are New, Improved, Fixed, in that order', () => {
    expect(WHATS_NEW_GROUPS.map((g) => [g.key, g.label])).toEqual([['new', 'New'], ['improved', 'Improved'], ['fixed', 'Fixed']])
  })

  it('no string here has a long dash, a straight apostrophe, or a word members do not get', () => {
    const strings = Object.values(copy).filter((v) => typeof v === 'string')
    expect(strings.length).toBeGreaterThanOrEqual(10)
    for (const s of strings) {
      expect(s, s).not.toMatch(/[—–]/)
      expect(s, s).not.toMatch(/'/)
      expect(s, s).not.toMatch(/ticket|resolved|in progress/i)
    }
  })
})

describe('a week\'s heading', () => {
  it('"Week of December 21" for a week of this year', () => {
    expect(weekHeading('2026-12-21', '', 2026)).toBe('Week of December 21')
    expect(weekHeading('2026-06-01', '', 2026)).toBe('Week of June 1')
  })

  it('carries the year when the week is not of this year', () => {
    expect(weekHeading('2025-12-29', '', 2026)).toBe('Week of December 29, 2025')
    expect(weekHeading('2026-12-21', '', 2027)).toBe('Week of December 21, 2026')
  })

  it('is read from the digits: no time zone can move it a day', () => {
    // a Date built from "2026-03-01" is February 28 in New York; the heading must not be
    expect(longDate('2026-03-01', 2026)).toBe('March 1')
    expect(longDate('2026-03-01T00:00:00Z', 2026)).toBe('March 1')
  })

  it('falls back to the server\'s own label when the week is not a date', () => {
    expect(weekHeading('', 'Week of December 21', 2026)).toBe('Week of December 21')
    expect(weekHeading('not a date', '  Week of May 4 ', 2026)).toBe('Week of May 4')
    expect(weekHeading('2026-13-40', 'This week', 2026)).toBe('This week')
    expect(weekHeading(null, null, 2026)).toBe('')
    expect(longDate('2026-00-10', 2026)).toBe('')
  })

  it('with no year given it uses the clock\'s', () => {
    const y = new Date().getFullYear()
    expect(weekHeading(y + '-12-21')).toBe('Week of December 21')
    expect(weekHeading((y - 1) + '-12-21')).toBe('Week of December 21, ' + (y - 1))
  })
})

describe('cleanGroups: a week\'s groups as they are shown', () => {
  it('New, Improved, Fixed in that order, whatever order they arrive in', () => {
    const groups = cleanGroups([
      { key: 'fixed', items: [{ line: 'c', credit: false }] },
      { key: 'new', items: [{ line: 'a', credit: false }] },
      { key: 'improved', items: [{ line: 'b', credit: true }] },
    ])
    expect(groups.map((g) => [g.key, g.label])).toEqual([['new', 'New'], ['improved', 'Improved'], ['fixed', 'Fixed']])
    expect(groups[1].items).toEqual([{ line: 'b', credit: true }])
  })

  it('a group with no lines is left out, and so is a group it does not know', () => {
    const groups = cleanGroups([
      { key: 'new', items: [] },
      { key: 'improved', items: [{ line: '   ', credit: false }, { line: null }] },
      { key: 'fixed', items: [{ line: ' Kept. ', credit: 1 }] },
      { key: 'removed', items: [{ line: 'Never shown.' }] },
    ])
    expect(groups).toEqual([{ key: 'fixed', label: 'Fixed', items: [{ line: 'Kept.', credit: true }] }])
  })

  it('keeps a line\'s text and whether it is credited, and nothing else that came with it', () => {
    const [g] = cleanGroups([{ key: 'new', label: 'Shiny', items: [{ line: 'A line.', credit: true, ref: 'R-1042', source: 'session', id: 7 }] }])
    expect(g).toEqual({ key: 'new', label: 'New', items: [{ line: 'A line.', credit: true }] })
  })

  it('anything that is not a list of groups is no groups', () => {
    for (const bad of [null, undefined, 'x', 3, {}, [null, 4, 'new']]) expect(cleanGroups(bad)).toEqual([])
  })
})

describe('cleanWeeks: the weeks as they are listed', () => {
  const week = (w, line = 'A line.') => ({ week: w, label: 'Week of something', groups: [{ key: 'new', items: [{ line, credit: false }] }] })

  it('newest first, each week once, a week with no lines left out', () => {
    const weeks = cleanWeeks([week('2026-12-07'), week('2026-12-21'), { week: '2026-12-28', groups: [] }, week('2026-12-14'), week('2026-12-21', 'A second copy.')])
    expect(weeks.map((w) => w.week)).toEqual(['2026-12-21', '2026-12-14', '2026-12-07'])
    expect(weeks[0].groups[0].items[0].line).toBe('A line.')
  })

  it('at most 26 weeks: the newest 26', () => {
    const many = Array.from({ length: 40 }, (_, i) => week('2026-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0')))
    const weeks = cleanWeeks(many)
    expect(WEEKS_MAX).toBe(26)
    expect(weeks).toHaveLength(26)
    expect(weeks[0].week).toBe('2026-02-12')
    expect(weeks.at(-1).week).toBe('2026-01-15')
  })

  it('anything that is not a list of weeks is no weeks', () => {
    for (const bad of [null, undefined, {}, 'x', [null, { groups: [] }, { week: 5 }]]) expect(cleanWeeks(bad)).toEqual([])
  })
})

describe('groupsFromEntries: the owner\'s lines as a member would be shown them', () => {
  it('each line in its group, in its position, credited or not', () => {
    const groups = groupsFromEntries([
      { id: 3, grp: 'fixed', line: 'Third.', credit: 1, source: 'session', ref: 'R-1042', position: 0 },
      { id: 2, grp: 'new', line: 'Second in New.', credit: 0, source: 'owner', ref: '', position: 1 },
      { id: 1, grp: 'new', line: 'First in New.', credit: true, source: 'owner', ref: '', position: 0 },
    ])
    expect(groups).toEqual([
      { key: 'new', label: 'New', items: [{ line: 'First in New.', credit: true }, { line: 'Second in New.', credit: false }] },
      { key: 'fixed', label: 'Fixed', items: [{ line: 'Third.', credit: true }] },
    ])
  })

  it('a private note never reaches the member\'s side', () => {
    const groups = groupsFromEntries([{ id: 1, grp: 'new', line: 'A line.', credit: 0, source: 'session', ref: 'R-1042', position: 0 }])
    expect(JSON.stringify(groups)).not.toMatch(/R-1042|session|ref/)
  })

  it('no lines, no groups', () => {
    expect(groupsFromEntries([])).toEqual([])
    expect(groupsFromEntries(null)).toEqual([])
  })
})
