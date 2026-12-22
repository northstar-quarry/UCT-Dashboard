// The studio's keyboard and screen-reader rules, each as a table: positives and the cases that must stay as they were.
import { describe, it, expect, afterEach } from 'vitest'
import { escapeLeaves, replyAnnouncement, returnFocusTo, chipName } from './dockKeys'

const el = (tagName, more = {}) => ({ tagName, ...more })

describe('Escape closes the dock', () => {
  it.each([
    ['a button in the dock', el('BUTTON')],
    ['the dock itself', el('ASIDE')],
    ['the message box with nothing typed', el('TEXTAREA', { value: '' })],
    ['the message box holding only spaces', el('TEXTAREA', { value: '  \n ' })],
    ['a tick box', el('INPUT', { type: 'checkbox', value: 'on' })],
  ])('from %s', (_n, target) => { expect(escapeLeaves({ key: 'Escape', target })).toBe(true) })

  it.each([
    ['words are typed and not sent', { key: 'Escape', target: el('TEXTAREA', { value: 'only on big volume' }) }],
    ['a number is half typed in a field', { key: 'Escape', target: el('INPUT', { type: 'text', value: '21' }) }],
    ['a pick list has the key', { key: 'Escape', target: el('SELECT', { value: '' }) }],
    ['something inside already took the key', { key: 'Escape', defaultPrevented: true, target: el('BUTTON') }],
    ['the key is part of composing a character', { key: 'Escape', isComposing: true, target: el('TEXTAREA', { value: '' }) }],
    ['text is being edited in place', { key: 'Escape', target: el('DIV', { isContentEditable: true }) }],
    ['the key is another key', { key: 'Enter', target: el('BUTTON') }],
  ])('but not when %s', (_n, e) => { expect(escapeLeaves(e)).toBe(false) })
})

describe('what a screen reader is told when a reply arrives', () => {
  const shown = (over) => ({ meaning: '', text: [], notes: [], steps: [], choices: [], ...over })
  it('a build: the card\'s meaning, then the first line of the reply; never the folded rest', () => {
    expect(replyAnnouncement(shown({ meaning: 'Marks an undercut and rally.', text: ['Built it on the price chart.', 'second'], more: 'the long tail' }), { kind: 'created' }))
      .toBe('The UCT Agent: Marks an undercut and rally. Built it on the price chart.')
  })
  it('a question is read whole, and the reader is told answers follow', () => {
    expect(replyAnnouncement(shown({ text: ['Two readings fit.', 'Closing prices or highs and lows?'], choices: ['On closes', 'On wicks'] }), { kind: 'question' }))
      .toBe('The UCT Agent: Two readings fit. Closing prices or highs and lows? 2 choices follow.')
  })
  it('a refusal says why and that one way forward follows', () => {
    expect(replyAnnouncement(shown({ text: ['That was not built.'], notes: ['Nothing on your chart changed.'], steps: [{ label: 'Try again' }] }), { kind: 'refusal' }))
      .toBe('The UCT Agent: That was not built. Nothing on your chart changed. One button follows.')
  })
  it('a build\'s notes are not read out (they sit under the reply for whoever wants them)', () => {
    expect(replyAnnouncement(shown({ text: ['Built it.'], notes: ['Not tested here.'] }), { kind: 'created' })).toBe('The UCT Agent: Built it.')
  })
  it.each([
    ['a turn is still running', shown({ text: ['Built it.'] }), { kind: 'created', busy: true }],
    ['there is no reply', null, {}],
    ['the reply has no words', shown({ text: ['  '] }), { kind: 'answer' }],
  ])('nothing is said while %s', (_n, s, ctx) => { expect(replyAnnouncement(s, ctx)).toBe('') })
})

describe('focus goes back to what opened the dock', () => {
  afterEach(() => { document.body.innerHTML = '' })
  const button = (name) => { const b = document.createElement('button'); b.textContent = name; document.body.appendChild(b); return b }
  it('when closing left focus nowhere', () => {
    const opener = button('Create indicator')
    expect(document.activeElement).toBe(document.body)
    expect(returnFocusTo(opener)).toBe(true)
    expect(document.activeElement).toBe(opener)
  })
  it('never away from a window the close opened', () => {
    const opener = button('Create indicator')
    const editor = button('Script editor')
    editor.focus()
    expect(returnFocusTo(opener)).toBe(false)
    expect(document.activeElement).toBe(editor)
  })
  it('never to a control that is gone', () => {
    const opener = button('A sheet row')
    opener.remove()
    expect(returnFocusTo(opener)).toBe(false)
    expect(returnFocusTo(null)).toBe(false)
  })
})

describe('a rule chip\'s name', () => {
  it('a gold-dot chip says it was chosen for the member and can be changed', () => {
    expect(chipName('flip', 'the lowest low of the last 10 bars')).toBe('Chosen for you: the lowest low of the last 10 bars. Press to see the other choices.')
  })
  it('a reading says it is how the words were read', () => {
    expect(chipName('reading', 'close above the 50-day average')).toMatch(/^How your words were read: close above the 50-day average\./)
  })
  it('a number says its name once', () => {
    expect(chipName('setting', '20 bars', 'Lookback')).toBe('Lookback: 20 bars. Press to change it.')
    expect(chipName('setting', '20 bars', '20 bars')).toBe('20 bars. Press to change it.')
    expect(chipName('setting', '20 bars')).toBe('20 bars. Press to change it.')
  })
})
