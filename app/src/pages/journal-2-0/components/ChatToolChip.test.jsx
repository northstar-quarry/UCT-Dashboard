import fs from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import ChatToolChips from './ChatToolChip'
import toolWords, { CHANGES, toolIcon } from './compass/toolWords'

const TOOLS = fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../api/services/journal_two/coach_chat_tools.py'), 'utf8')
const SERVER = TOOLS.split(/"name": "(?=[a-z_]+",)/).slice(1).map((s) => ({ name: s.slice(0, s.indexOf('"')), asks: s.includes('"requires_confirm": True') }))

const did = (id, result) => ({ [id]: { tool_call_id: id, result } })
const groups = () => [...document.querySelectorAll('span')].filter((s) => /^(Looked at|Changed|Not changed)$/.test(s.textContent)).map((s) => [s.textContent, ...within(s.parentElement).getAllByRole('button').map((b) => b.textContent)])
const open = (name) => { fireEvent.click(screen.getByRole('button', { name })); return screen.getByRole('region', { name }).textContent }

describe('the tools of Compass in words', () => {
  it('knows every tool the server has, and which of them change something', () => {
    expect(SERVER.length).toBeGreaterThan(40)
    expect(SERVER.filter((t) => t.asks).map((t) => t.name).sort()).toEqual(Object.keys(CHANGES).sort())
  })
  it('names each of them in words, with a picture of its own', () => {
    for (const { name } of SERVER) {
      expect(toolWords(name)).toMatch(/^[A-Z][\w+' -]*$/)
      expect(toolWords(name)).not.toMatch(/_|\b(get|list|analyze|exec)\b/i)
    }
    expect(SERVER.filter(({ name }) => toolIcon(name) === 'search' && !/recent_trades|search_|archive|onboarding/.test(name))).toEqual([])
    expect([toolWords('some_new_tool'), toolIcon('some_new_tool')]).toEqual(['Some new tool', 'search'])
  })
})

describe('ChatToolChips', () => {
  afterEach(() => { delete Element.prototype.scrollIntoView })

  it('what opens under the last answer comes into sight, and what was pressed stays there', () => {
    const seen = []
    Element.prototype.scrollIntoView = vi.fn(function into(how) { seen.push([this.getAttribute('role') || this.textContent, how.block]) })
    render(<ChatToolChips calls={[{ id: 'a', name: 'get_setup_stats', status: 'confirmed' }]} results={did('a', { setups: [{ setup: 'VCP', trade_count: 23 }] })} />)
    expect(seen).toEqual([])
    open('Setup stats')
    expect(seen).toEqual([['region', 'nearest'], ['Setup stats', 'nearest']])
    fireEvent.click(screen.getByRole('button', { name: 'Setup stats' }))
    expect(seen).toHaveLength(2)
  })

  it('what it looked at, what it changed and what stayed as it was', () => {
    render(<ChatToolChips
      calls={[
        { id: 'a', name: 'get_setup_stats', status: 'confirmed' }, { id: 'b', name: 'mute_setup', status: 'confirmed' }, { id: 'c', name: 'set_weekly_focus', status: 'cancelled', preview: { narration: 'Make this your focus for the week: “Fewer trades.”' } },
        { id: 'd', name: 'tag_trade', status: 'confirmed', preview: { narration: 'Add to your META trade of December 25: the mistake “FOMO”.' } },
      ]}
      results={{ ...did('a', { setups: [{ setup: 'VCP', trade_count: 23 }] }), ...did('b', { ok: true, summary: 'VCP is muted until January 15, 2027.' }), ...did('c', { ok: false, cancelled: true, reason: 'user_cancelled' }), ...did('d', { ok: false, error: 'trade not found' }) }}
    />)
    expect(groups()).toEqual([['Looked at', 'Setup stats'], ['Changed', 'Muted setups'], ['Not changed', 'Your focus for the week', 'Tags of a trade']])
    expect(open('Setup stats')).toContain('VCP23')
    expect(open('Muted setups')).toBe('VCP is muted until January 15, 2027.')
    expect(open('Your focus for the week')).toBe('Make this your focus for the week: “Fewer trades.”You said not now.')
    expect(open('Tags of a trade')).toBe('Add to your META trade of December 25: the mistake “FOMO”.It could not be saved.')
    fireEvent.click(screen.getByRole('button', { name: 'Tags of a trade' }))
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('says nothing yet of what is still asked, and nothing at all of what was never asked', () => {
    const { container } = render(<ChatToolChips
      calls={[{ id: 'a', name: 'mute_setup', status: 'pending_confirm' }, { id: 'b', name: 'tag_trade', status: 'cancelled' }, { id: 'c', name: 'set_weekly_focus', status: 'confirmed' }]}
      results={did('b', { ok: false, error: 'trade not found' })}
    />)
    expect(container).toBeEmptyDOMElement()
  })

  it('a look-up whose answer is not there yet says so', () => {
    render(<ChatToolChips calls={[{ id: 'a', name: 'get_setup_stats', status: 'pending' }]} />)
    expect(open('Setup stats')).toBe('No answer yet.')
  })
})
