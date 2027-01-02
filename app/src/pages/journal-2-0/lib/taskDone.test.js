// A finished task is crossed out and dim; an open one under it is neither. Until 2026-12-31 the line went through everything under it.
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const task = (id, done, under = '') => `<li data-checked="${done}"><label><input type="checkbox"></label><div><p id="${id}">${id}</p>${under}</div></li>`
const list = (...items) => `<ul data-type="taskList">${items.join('')}</ul>`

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
