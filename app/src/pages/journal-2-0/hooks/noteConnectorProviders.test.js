// (2026-12-26, bytes.notebook_first_open) the connector PROVIDER ROSTER is data in its own module, so the note view's
// source-removed notice names the app without bringing the whole connectors hook (SWR, the status normalizers) into
// the Notebook's first open. One roster: useNoteConnectors.js re-exports the same array, never a copy.
//   P1 the hook's export IS the data module's array (the same object)
//   P2 the notice reads the data module, never the hook (a static import of the hook puts it back in first open)
//   P3 the data module imports nothing (it stays data)
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NOTE_CONNECTOR_PROVIDERS as FROM_DATA } from './noteConnectorProviders'
import { NOTE_CONNECTOR_PROVIDERS as FROM_HOOK, normalizeStatus } from './useNoteConnectors'

const read = (...p) => readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', ...p), 'utf8')

describe('the connector provider roster, off the first open', () => {
  it('P1 one roster: the hook re-exports the data module\'s very array, and still reads it', () => {
    expect(FROM_HOOK).toBe(FROM_DATA)
    expect(FROM_DATA.map((p) => p.key)).toEqual(['roam', 'craft', 'notion', 'obsidian', 'evernote'])
    expect(Object.keys(normalizeStatus({ providers: {} }).providers)).toEqual(FROM_DATA.map((p) => p.key))
  })
  it('P2 the source-removed notice imports the roster, never the connectors hook', () => {
    const src = read('components', 'notebook', 'SourceRemovedNotice.jsx')
    expect(src).toMatch(/from '\.\.\/\.\.\/hooks\/noteConnectorProviders'/)
    expect(src).not.toMatch(/useNoteConnectors/)
  })
  it('P3 the roster module is data: it imports nothing', () => {
    expect(read('hooks', 'noteConnectorProviders.js')).not.toMatch(/^\s*import\s/m)
  })
})
