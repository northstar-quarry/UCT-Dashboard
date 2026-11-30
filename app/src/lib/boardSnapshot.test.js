// lib/boardSnapshot.js — the device's copy of a member's board (REPEAT-VISIT INSTANT OPEN, step 1).
//   S1 read only for the member it names, with the signed-in mark, younger than 7 days, flag on; otherwise DELETED
//   S2 armed prefs are served only for the member the page holds now
//   S3 written only for the member the page holds, from the prefs given, tagged with the rev
//   S4 reconcile: a /me naming another member, or nobody, deletes it; setSignedInHint(false) deletes it
//   S5 a member change inside the page disarms and deletes it
import { describe, test, expect, beforeEach } from 'vitest'
import {
  BOARD_SNAPSHOT_KEY, BOARD_SNAPSHOT_FLAG_KEY, BOARD_SNAPSHOT_MAX_AGE_MS,
  armBoardSnapshot, provisionalBoardPrefs, readBoardSnapshot, writeBoardSnapshot, reconcileBoardSnapshot,
  boardSnapshotRev, SESSION_COOKIE_MAX_AGE_MS, refusesWhileProvisional, BOARD_SNAPSHOT_PREF_KEYS, __resetBoardSnapshotForTests,
} from './boardSnapshot'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'
import { setSignedInHint, SIGNED_IN_HINT } from './bootFetch'

const BOARD = JSON.stringify({ widgets: [{ id: 'a1', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: {} }], cols: 24, version: 1 })
const PREFS = { charts_workspace_layout: BOARD, charts_workspace_groups: JSON.stringify({ A: 'NVDA' }), charts_active_template: JSON.stringify({ id: 7, name: 'Main' }), chart_settings: JSON.stringify({ extendedHoursShading: false }), watchlist_settings: '{"x":1}' }

function seed(user = 'A', { at = Date.now(), rev = '5|7' } = {}) {
  localStorage.setItem(BOARD_SNAPSHOT_KEY, JSON.stringify({ v: 1, userId: user, rev, at, prefs: { charts_workspace_layout: BOARD } }))
}

beforeEach(() => {
  localStorage.clear()
  __resetBoardSnapshotForTests()
  __resetPrefsSessionForTests()
  localStorage.setItem(BOARD_SNAPSHOT_FLAG_KEY, '1')
  localStorage.setItem(SIGNED_IN_HINT, '1')
})

describe('S1 reading the record', () => {
  test('the member it names gets it', () => {
    seed('A')
    expect(readBoardSnapshot({ user: 'A' })?.userId).toBe('A')
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).not.toBeNull()
  })
  test('another member gets nothing, and the record is deleted', () => {
    seed('A')
    expect(readBoardSnapshot({ user: 'B' })).toBeNull()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('without the signed-in mark: nothing, deleted', () => {
    seed('A')
    localStorage.removeItem(SIGNED_IN_HINT)
    expect(readBoardSnapshot({ user: 'A' })).toBeNull()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('7 days old: nothing, deleted; just under: read', () => {
    const now = Date.now()
    seed('A', { at: now - BOARD_SNAPSHOT_MAX_AGE_MS + 1000 })
    expect(readBoardSnapshot({ user: 'A', now })).not.toBeNull()
    seed('A', { at: now - BOARD_SNAPSHOT_MAX_AGE_MS })
    expect(readBoardSnapshot({ user: 'A', now })).toBeNull()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('flag off: never armed', () => {
    seed('A')
    localStorage.setItem(BOARD_SNAPSHOT_FLAG_KEY, '0')
    expect(armBoardSnapshot({ user: 'A' })).toBeNull()
  })
  test('no member known: never armed', () => {
    seed('A')
    expect(armBoardSnapshot({ user: undefined })).toBeNull()
  })
})

describe('S2 the armed prefs', () => {
  test('served for the member the page holds, and for nobody else', () => {
    seed('A')
    publishPrefsUser('A')
    expect(armBoardSnapshot()).not.toBeNull()
    expect(provisionalBoardPrefs()?.charts_workspace_layout).toBe(BOARD)
    publishPrefsUser('B')
    expect(provisionalBoardPrefs()).toBeNull()
  })
  test('armed for A while the page holds B (no member-change event between): not served', () => {
    seed('A')
    publishPrefsUser('B')
    expect(armBoardSnapshot({ user: 'A' })).not.toBeNull()
    expect(provisionalBoardPrefs()).toBeNull()
  })
  test('a numeric id and its string are the same member', () => {
    seed(42)
    publishPrefsUser(42)
    expect(armBoardSnapshot()).not.toBeNull()
  })
})

describe('S3 writing the record', () => {
  test('the board keys only, tagged with the member and the rev', () => {
    publishPrefsUser('A')
    expect(writeBoardSnapshot({ user: 'A', prefs: PREFS, docVersion: 5 })).toBe(true)
    const r = JSON.parse(localStorage.getItem(BOARD_SNAPSHOT_KEY))
    expect(r.userId).toBe('A')
    expect(r.rev).toBe('5|7')
    expect(r.prefs.charts_workspace_layout).toBe(BOARD)
    expect(r.prefs.watchlist_settings).toBeUndefined()
  })
  test('never for a member the page does not hold', () => {
    publishPrefsUser('B')
    expect(writeBoardSnapshot({ user: 'A', prefs: PREFS, docVersion: 5 })).toBe(false)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('flag off: nothing written', () => {
    publishPrefsUser('A')
    localStorage.setItem(BOARD_SNAPSHOT_FLAG_KEY, '0')
    expect(writeBoardSnapshot({ user: 'A', prefs: PREFS, docVersion: 5 })).toBe(false)
  })
  test('the rev: a dark store and no template', () => {
    expect(boardSnapshotRev(null, null)).toBe('dark|')
    expect(boardSnapshotRev(12, '{"id":3}')).toBe('12|3')
  })
})

describe('S4 the /me answer and sign-out', () => {
  test('a /me naming another member deletes it', () => {
    seed('A')
    reconcileBoardSnapshot('B')
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('a /me naming the same member keeps it', () => {
    seed('A')
    reconcileBoardSnapshot('A')
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).not.toBeNull()
  })
  test('signed out deletes it', () => {
    seed('A')
    reconcileBoardSnapshot(null)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('setSignedInHint(false) deletes it', () => {
    seed('A')
    setSignedInHint(false)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('control: setSignedInHint(true) keeps it', () => {
    seed('A')
    setSignedInHint(true)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).not.toBeNull()
  })
})

describe('S6 review of #3357', () => {
  test('(b) never older than the session cookie: the cap is min(7 days, the cookie lifetime)', () => {
    expect(BOARD_SNAPSHOT_MAX_AGE_MS).toBe(Math.min(7 * 86400000, SESSION_COOKIE_MAX_AGE_MS))
  })
  test('(b) never written without the signed-in mark, and an old record goes', () => {
    seed('A')
    publishPrefsUser('A')
    localStorage.removeItem(SIGNED_IN_HINT)
    expect(writeBoardSnapshot({ user: 'A', prefs: PREFS, docVersion: 5 })).toBe(false)
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
  test('(b) another tab clearing the mark (a storage event) deletes it', () => {
    seed('A')
    publishPrefsUser('A')
    armBoardSnapshot()
    window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_IN_HINT, newValue: null }))
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
})

describe('S7 the workspace writers\' refusal (refusesWhileProvisional)', () => {
  test('provisional: every key the record holds is refused, any other key is not', () => {
    for (const k of BOARD_SNAPSHOT_PREF_KEYS) expect(refusesWhileProvisional(true, k)).toBe(true)
    for (const k of ['watchlist_columns', 'watchlist_settings', 'charts_vol_pane_pct', 'indicator_templates', 'default_chart_tf']) {
      expect(refusesWhileProvisional(true, k)).toBe(false)
    }
  })
  test('not provisional: nothing is refused', () => {
    for (const k of [...BOARD_SNAPSHOT_PREF_KEYS, 'watchlist_columns']) expect(refusesWhileProvisional(false, k)).toBe(false)
  })
})

describe('S5 a member change inside the page', () => {
  test('disarms and deletes it', () => {
    seed('A')
    publishPrefsUser('A')
    armBoardSnapshot()
    publishPrefsUser('B')
    expect(provisionalBoardPrefs()).toBeNull()
    expect(localStorage.getItem(BOARD_SNAPSHOT_KEY)).toBeNull()
  })
})
