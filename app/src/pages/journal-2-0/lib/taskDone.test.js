// A finished task is crossed out and dim; an open one under it is neither. Until 2026-12-31 the line went through everything under it.
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const task = (id, done, under = '') => `<li data-checked="${done}"><label><input type="checkbox"></label><div><p id="${id}">${id}</p>${under}</div></li>`
const list = (...items) => `<ul data-type="taskList">${items.join('')}</ul>`

// The small note of the Charts board stands outside the Journal (html[data-journal-page]), where nothing says that the page is dark:
// the browser drew a white tick box there, and a black calendar in the date field of the "@" list.
it('outside the Journal, a control of the browser is drawn by the note, or is told whether it is dark', () => {
  const read = (file) => readFileSync(resolve(process.cwd(), 'src/pages', file), 'utf8').replace(/\/\*[^]*?\*\//g, '')
  const ticks = [...read('charts/widgets/NotebookWidget.module.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, at]) => /input\[type="checkbox"\]\s*$/.test(at))
  expect(ticks).toHaveLength(1)
  expect(ticks[0][2]).toMatch(/appearance: none;[^]*border: [^;]*var\(--u-text\)/)
  const dates = read('journal-2-0/components/notebook/DateSuggestList.module.css')
  expect(dates).toMatch(/^\.menu \{[^}]*color-scheme: dark;/m)
  expect(dates).toMatch(/^:global\(\[data-theme='light'\]\) \.menu \{ color-scheme: light; \}/m)
})

it.each(['journal-2-0/lib/noteContent.css', 'charts/widgets/NotebookWidget.module.css'])('%s', (file) => {
  const css = readFileSync(resolve(process.cwd(), 'src/pages', file), 'utf8').replace(/\/\*[^]*?\*\//g, '').replace(/:global\(([^()]*)\)/g, '$1')
  const crossed = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, at, says]) => at.includes('data-checked="true"') && says.includes('line-through'))
  expect(crossed, 'one rule crosses a finished task out').toHaveLength(1)
  expect(crossed[0][2], 'and the same one makes it dim').toMatch(/color: var\(--[a-z-]*dim\)/)

  const page = document.createElement('div')
  page.className = 'uRoot'
  page.innerHTML = `<div class="editorBody"><div class="ProseMirror uctProse">${list(
    task('finished', true, list(task('open-under-it', false), task('finished-under-it', true))),
    task('open', false, list(task('finished-under-an-open-one', true))),
  )}</div></div>`
  const ids = [...page.querySelectorAll('p')].filter(p => p.closest(crossed[0][1].trim())).map(p => p.id)      // a line goes through all that is inside
  expect(ids).toEqual(['finished', 'finished-under-it', 'finished-under-an-open-one'])
})
