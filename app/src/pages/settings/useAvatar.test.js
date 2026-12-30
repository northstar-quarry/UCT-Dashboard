// The avatar's initials, shown wherever a member has no photo (Settings home, the Account page).
// 2026-12-29 (phone UX audit #16): "Smoke (automated)" read "S(": each word gave its first CHARACTER, whatever it was.
import { describe, expect, test } from 'vitest'
import { initialsOf } from './useAvatar'

describe('initialsOf', () => {
  test('punctuation is never an initial: "Smoke (automated)" is SA, not S(', () => {
    expect(initialsOf('Smoke (automated)')).toBe('SA')
    expect(initialsOf('"Mac" O\u2019Neil')).toBe('MO')
    expect(initialsOf('\u2014 Dana')).toBe('D')            // a word of punctuation only gives nothing
  })

  test('CONTROL: the plain cases are as they were', () => {
    expect(initialsOf('Ada Lovelace')).toBe('AL')
    expect(initialsOf('  ada   lovelace  byron ')).toBe('AL')   // two at most, upper case, spaces ignored
    expect(initialsOf('Patrick')).toBe('P')                        // a single name: one initial
    expect(initialsOf('john.doe@example.test')).toBe('JD')         // an email address: the words of its name part
    expect(initialsOf('first_last-third')).toBe('FL')
  })

  test('nothing to show: a question mark, never an empty circle', () => {
    for (const none of ['', '   ', null, undefined, '(((', '...', '@']) expect(initialsOf(none)).toBe('?')
  })

  test('letters of every script count, each read as one whole character', () => {
    expect(initialsOf('\u674e \u5c0f\u9f99')).toBe('\u674e\u5c0f')                 // Chinese: the first character of each word
    expect(initialsOf('\u674e\u5c0f\u9f99')).toBe('\u674e')                         // written as one word: one initial
    expect(initialsOf('\u03c9mega team')).toBe('\u03a9T')                           // Greek, upper-cased
    expect(initialsOf('\u0438\u0432\u0430\u043d \u043f\u0435\u0442\u0440\u043e\u0432')).toBe('\u0418\u041f')   // Cyrillic
    // a letter keeps the marks written on it: Devanagari "ki" + "ra", and an e with a separate accent
    expect(initialsOf('\u0915\u093f\u0930\u0923 \u0930\u093e\u0935')).toBe('\u0915\u093f\u0930\u093e')
    expect(initialsOf('e\u0301mile zola')).toBe('E\u0301Z')
    // a letter outside the basic plane is two code units: it is not cut in half
    expect(initialsOf('\u{1d4d0}lice')).toBe('\u{1d4d0}')
  })

  test('a name that starts with a digit keeps it', () => {
    expect(initialsOf('42 trader')).toBe('4T')
  })
})
