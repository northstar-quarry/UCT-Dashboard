/**
 * Which column of the file holds what: a choice for each part of a trade, with the first value of a column beside its name.
 * For a file that is not recognized; the import window (ImportCsvModal) keeps what was chosen. `asked`: it was asked to go on,
 * so what is still to be chosen says so.
 */
import { ChoiceField, FormRow } from './formParts'
import { columnProblem, FIELDS } from './importWords'
import s from './ImportCsvModal.module.css'

const PAIRS = [0, 2, 4, 6, 8].map((i) => FIELDS.slice(i, i + 2))
const short = (v) => (v.length > 24 ? `${v.slice(0, 23)}…` : v)

export default function CsvColumnMapper({ headers, rawRows = [], columns, onChange, asked = false }) {
  const names = [...new Set(headers.filter((h) => h && h.trim()))]
  const first = Object.fromEntries(names.map((h) => [h, rawRows.map((r) => String(r[headers.indexOf(h)] ?? '').trim()).find(Boolean) || '']))
  const choices = names.map((h) => ({ value: h, label: first[h] ? `${h} (${short(first[h])})` : h }))
  return PAIRS.map((pair) => (
    <FormRow key={pair[0].key} long>
      {pair.map(({ key, label, needed }) => {
        const chosen = columns[key] || ''
        const wrong = chosen ? columnProblem(key, first[chosen]) : asked && needed ? 'Choose a column.' : null
        return (
          <div key={key} data-column={key}>
            <ChoiceField label={label} value={chosen} onChange={(v) => onChange(key, v)} hint={wrong && <span className={s.wrong}>{wrong}</span>}
              options={[{ value: '', label: needed ? 'Choose a column' : 'Not in the file' }, ...choices]} />
          </div>
        )
      })}
    </FormRow>
  ))
}
