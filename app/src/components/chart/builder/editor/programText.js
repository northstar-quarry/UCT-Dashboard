// app/src/components/chart/builder/editor/programText.js
//
// What a program's text says without running it, for the Code tab's notes: its code with the words blanked out, and the
// settings it declares.

/** `source` with every comment, string and template blanked out, each character's place kept. */
export function codeOnly(source) {
  return String(source || '').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g,
    (m) => m.replace(/[^\n]/g, ' '))
}

/**
 * The settings a program declares, read off a written-out `inputs: { ... }`; [] for a program with none. null where the
 * text alone cannot say: `inputs` named any other way (a variable, `inputs.x = ...`), a spread or a computed name in it, or
 * a program of another platform, whose settings are written differently.
 */
export function settingNamesOf(source) {
  const raw = String(source || '')
  const code = codeOnly(raw)
  if (/\bdeepvue\s*\(/.test(code)) return null
  const mentions = [...code.matchAll(/\binputs\b/g)]
  if (!mentions.length) return []
  const open = /^inputs\s*:\s*\{/.exec(code.slice(mentions[0].index))
  if (mentions.length > 1 || !open) return null
  const names = []
  let depth = 1
  let from = mentions[0].index + open[0].length      // where the entry being read starts
  for (let i = from; i < code.length; i += 1) {
    const c = code[i]
    const ends = depth === 1 && (c === ',' || c === '}')
    if (ends) {
      const entry = raw.slice(from, i)
      if (code.slice(from, i).trim() || /['"]/.test(entry)) {
        const name = /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:([A-Za-z_$][\w$]*)|'([^'\n]*)'|"([^"\n]*)")\s*(?::|\/|$)/.exec(entry)
        if (!name) return null
        names.push(name[1] || name[2] || name[3])
      }
      from = i + 1
    }
    if (c === '{' || c === '[' || c === '(') depth += 1
    else if (c === '}' || c === ']' || c === ')') { depth -= 1; if (!depth) return names }
  }
  return null
}
