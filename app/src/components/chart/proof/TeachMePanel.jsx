// app/src/components/chart/proof/TeachMePanel.jsx
//
// ⭐ H14 — "Teach me how it works": the indicator's own lesson (`teachMe.lessonOf` / `lessonOfTree`), read from its
// definition tree when the member opens it. Closed, it computes nothing. No step is prose a person wrote.
import { useMemo, useState } from 'react'
import { lessonOf, lessonOfTree, STEP } from './teachMe'
import { withoutGuardIds } from '../engine/ast/guardIdText'

const S = {
  box: { marginTop: 6, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5 },
  summary: { cursor: 'pointer', fontWeight: 600 },
  list: { margin: '4px 0 0', paddingLeft: 18 },
  part: { opacity: 0.9 },
  label: { fontWeight: 600 },
  note: { margin: '4px 0', opacity: 0.85 },
}

const LABEL = { [STEP.OUTPUT]: null, [STEP.PART]: 'Part', [STEP.SETTING]: 'Setting', [STEP.TRUST]: 'How far to trust it' }

function Lesson({ lesson }) {
  if (lesson.refusal) return <p style={S.note} data-teach-refused="">{lesson.refusal}</p>
  return (
    <ol style={S.list} data-teach-steps="">
      {lesson.steps.map((s, i) => (
        <li key={i} data-teach-step={s.kind} style={s.kind === STEP.PART ? S.part : undefined}>
          {s.kind === STEP.OUTPUT && s.title ? <span style={S.label}>{s.title}: </span> : null}
          {LABEL[s.kind] ? <span style={S.label}>{LABEL[s.kind]}: </span> : null}
          {withoutGuardIds(String(s.text || ''))}
        </li>
      ))}
    </ol>
  )
}

/** The lesson for `def`, or for a bare condition `tree` (a starter scan) when there is no definition. */
export default function TeachMe({ def = null, tree = null, name = null, proof = null }) {
  const [open, setOpen] = useState(false)
  const lesson = useMemo(() => {
    if (!open) return null
    if (def) return lessonOf(def, { proof })
    return lessonOfTree(tree, { name })
  }, [open, def, tree, name, proof])
  if (!def && !tree) return null
  return (
    <details style={S.box} data-teach-me="" onToggle={(e) => setOpen(e.currentTarget.open)}
      onClick={(e) => e.stopPropagation()}>
      <summary style={S.summary}>Teach me how it works</summary>
      {lesson ? <Lesson lesson={lesson} /> : null}
    </details>
  )
}
