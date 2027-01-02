import { useEffect, useMemo, useState } from 'react'
import { Pop, Choice } from './ScanPopover'
import UIcon from '../../../components/ui/UIcon'
import { useReloadHold } from '../../../lib/useReloadHold'
import { countScan, createScan, updateScan, refreshScanLibrary, minePick, parseAmount, showAmount } from './scanLibrary'
import styles from './ScanBuilder.module.css'

// The Scanner widget's "New scan" builder (owner 11-28, design A): name the scan, add any of
// the screener's criteria (market cap, EPS growth, $ volume, ADR %, RS, patterns, events…),
// each as field · condition · value, and watch how many stocks match while you edit. Saved
// scans land in My scans (optionally shared with the community) and open straight away.
// Every criterion must match (the screener ANDs its filters).

const RANGE_OPS = [
  { op: 'gte', label: 'at least' },
  { op: 'lte', label: 'at most' },
  { op: 'between', label: 'between' },
  { op: 'gt', label: 'above' },
  { op: 'lt', label: 'below' },
  { op: 'gt_col', label: 'above field' },
  { op: 'lt_col', label: 'below field' },
]
const ENUM_OPS = [{ op: 'in', label: 'is any of' }, { op: 'not_in', label: 'is none of' }]
const BOOL_OPS = [{ op: 'eq', label: 'is' }]
const opsFor = (type) => (type === 'enum' ? ENUM_OPS : type === 'bool' ? BOOL_OPS : RANGE_OPS)
const NOT_PICKABLE = new Set(['scan', 'list', 'tickers'])

let _uid = 0
const nextUid = () => `c${++_uid}`

/** A stored filter → an editable row. */
function rowFromFilter(f, metaByKey) {
  const m = metaByKey[f.key] || {}
  const unit = m.unit
  return {
    uid: nextUid(), key: f.key, op: f.op || (m.type === 'enum' ? 'in' : m.type === 'bool' ? 'eq' : 'gte'),
    min: showAmount(f.min ?? (f.op === 'gt' ? f.value : null), unit),
    max: showAmount(f.max ?? (f.op === 'lt' ? f.value : null), unit),
    value: f.value ?? (m.type === 'bool' ? 1 : ''),
    values: Array.isArray(f.values) ? f.values : (f.op === 'eq' && m.type === 'enum' && f.value != null ? [f.value] : []),
    other: f.other || '',
  }
}

/** An editable row → a stored filter, or null while it is incomplete. */
function filterFromRow(r, metaByKey) {
  const m = metaByKey[r.key]
  if (!m) return null
  if (m.type === 'bool') return { key: r.key, op: 'eq', value: Number(r.value) === 0 ? 0 : 1 }
  if (m.type === 'enum') {
    const values = (r.values || []).filter((v) => v != null && v !== '')
    return values.length ? { key: r.key, op: r.op === 'not_in' ? 'not_in' : 'in', values } : null
  }
  if (/_col$/.test(r.op)) return r.other ? { key: r.key, op: r.op, other: r.other } : null
  const min = parseAmount(r.min), max = parseAmount(r.max)
  if (r.op === 'between') return min != null && max != null ? { key: r.key, op: 'between', min, max } : null
  if (r.op === 'gte' || r.op === 'gt') return min != null ? { key: r.key, op: r.op, min } : null
  if (r.op === 'lte' || r.op === 'lt') return max != null ? { key: r.key, op: r.op, max } : null
  return null
}

const enumOptions = (m) => {
  const out = []
  const seen = new Set()
  for (const p of [...(m?.presets || []), ...(m?.options || []).map((o) => (typeof o === 'object' ? o : { label: String(o), value: o }))]) {
    const v = p?.value ?? (Array.isArray(p?.values) ? null : undefined)
    if (v == null || seen.has(String(v))) continue
    seen.add(String(v))
    out.push({ value: v, label: p.label || String(v) })
  }
  return out
}

// The criteria picker: search every field, or browse by category.
function FieldPicker({ anchor, meta, onPick, onClose, only = null }) {
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('all')
  const cats = useMemo(() => (meta?.categories || []).filter((c) => !['my_scans', 'my_lists'].includes(c.key)), [meta])
  const catLabel = useMemo(() => Object.fromEntries(cats.map((c) => [c.key, c.label])), [cats])
  const fields = useMemo(() => {
    const base = only
      ? only
      : (meta?.filters || []).filter((f) => !f.picker_hidden && !NOT_PICKABLE.has(f.key) && catLabel[f.category] && ['range', 'enum', 'bool'].includes(f.type) && !f.control)
    const t = q.trim().toLowerCase()
    return base
      .filter((f) => only || cat === 'all' || f.category === cat)
      .filter((f) => !t || `${f.label} ${f.description || ''} ${f.key}`.toLowerCase().includes(t))
      .slice(0, 400)
  }, [meta, q, cat, only, catLabel])
  return (
    <Pop anchor={anchor} onClose={onClose} width={420} className={styles.picker}>
      <label className={styles.pickFind}>
        <UIcon name="search" size={12} gold={false} />
        <input autoFocus placeholder={only ? 'Compare with…' : 'Search criteria…'} aria-label="Search criteria" value={q} onChange={(e) => setQ(e.target.value)} />
        {!only && <span className={styles.pickCount}>{(meta?.filters || []).length} criteria</span>}
      </label>
      {!only && (
        <div className={styles.pickTabs} role="tablist">
          {[{ key: 'all', label: 'All' }, ...cats].map((c) => (
            <button key={c.key} type="button" role="tab" aria-selected={cat === c.key}
              className={`${styles.pickTab}${cat === c.key ? ' ' + styles.pickTabOn : ''}`}
              onClick={() => setCat(c.key)}>{c.label}</button>
          ))}
        </div>
      )}
      <div className={styles.pickList}>
        {fields.map((f) => (
          <button key={f.key} type="button" className={styles.pickRow} onClick={() => onPick(f)} title={f.description || f.label}>
            <span className={styles.pickText}>
              <span className={styles.pickName}>{f.label}{f.unit && f.unit !== '%' ? '' : ''}</span>
              {f.description && <span className={styles.pickHint}>{f.description}</span>}
            </span>
            <span className={styles.pickCat}>{catLabel[f.category] || ''}</span>
          </button>
        ))}
        {!fields.length && <div className={styles.pickEmpty}>No criteria match “{q}”.</div>}
      </div>
    </Pop>
  )
}

function ValueEditor({ row, m, metaByKey, comparable, onChange }) {
  const [otherAnchor, setOtherAnchor] = useState(null)
  const [enumAnchor, setEnumAnchor] = useState(null)
  const unitHint = m.unit === '$' ? 'e.g. 20M' : m.unit === '%' ? '%' : ''
  if (m.type === 'bool') {
    return <Choice label={`${m.label} value`} value={Number(row.value) === 0 ? 0 : 1} options={[{ value: 1, label: 'Yes' }, { value: 0, label: 'No' }]} onChange={(v) => onChange({ value: v })} wide />
  }
  if (m.type === 'enum') {
    const opts = enumOptions(m)
    const chosen = row.values || []
    const text = chosen.length ? chosen.map((v) => opts.find((o) => String(o.value) === String(v))?.label || v).join(', ') : 'Choose…'
    return (
      <>
        <button type="button" className={`${styles.choice} ${styles.choiceWide}`} onClick={(e) => setEnumAnchor(enumAnchor ? null : e.currentTarget)} aria-haspopup="listbox" aria-label={`${m.label} values`}>
          <span className={styles.choiceText}>{text}</span><UIcon name="chevronDown" size={11} gold={false} />
        </button>
        {enumAnchor && (
          <Pop anchor={enumAnchor} onClose={() => setEnumAnchor(null)} width={240}>
            <div className={styles.menuList}>
              {opts.map((o) => {
                const on = chosen.some((v) => String(v) === String(o.value))
                return (
                  <button key={String(o.value)} type="button" role="option" aria-selected={on} className={styles.checkRow}
                    onClick={() => onChange({ values: on ? chosen.filter((v) => String(v) !== String(o.value)) : [...chosen, o.value] })}>
                    <span className={`${styles.softSq}${on ? ' ' + styles.softSqOn : ''}`} aria-hidden="true">{on ? '✓' : ''}</span>
                    <span>{o.label}</span>
                  </button>
                )
              })}
              {!opts.length && <div className={styles.pickEmpty}>No values to choose from.</div>}
            </div>
          </Pop>
        )}
      </>
    )
  }
  if (/_col$/.test(row.op)) {
    const otherLabel = metaByKey[row.other]?.label || comparable.find((c) => c.key === row.other)?.label
    return (
      <>
        <button type="button" className={`${styles.choice} ${styles.choiceWide}`} onClick={(e) => setOtherAnchor(otherAnchor ? null : e.currentTarget)} aria-label="Compare with field">
          <span className={styles.choiceText}>{otherLabel || 'Choose a field…'}</span><UIcon name="chevronDown" size={11} gold={false} />
        </button>
        {otherAnchor && <FieldPicker anchor={otherAnchor} only={comparable.filter((c) => c.key !== row.key)} onPick={(f) => { onChange({ other: f.key }); setOtherAnchor(null) }} onClose={() => setOtherAnchor(null)} />}
      </>
    )
  }
  const input = (k, ph) => (
    <span className={styles.numWrap}>
      <input className={styles.num} inputMode="decimal" aria-label={`${m.label} ${k === 'min' ? 'from' : 'to'}`} placeholder={ph}
        value={row[k]} onChange={(e) => onChange({ [k]: e.target.value })}
        aria-invalid={row[k] !== '' && parseAmount(row[k]) == null ? 'true' : undefined} />
      {m.unit === '%' && <span className={styles.unit}>%</span>}
    </span>
  )
  if (row.op === 'between') return <span className={styles.between}>{input('min', 'from')}<span className={styles.and}>and</span>{input('max', 'to')}</span>
  return input(row.op === 'gte' || row.op === 'gt' ? 'min' : 'max', unitHint || 'value')
}

export default function ScanBuilder({ meta, initial = null, onCancel, onSaved }) {
  useReloadHold(true, 'a scan being built')                              // lib/quietReload.js: until it is saved it is in this page only
  const metaByKey = useMemo(() => Object.fromEntries((meta?.filters || []).map((f) => [f.key, f])), [meta])
  const catLabel = useMemo(() => Object.fromEntries((meta?.categories || []).map((c) => [c.key, c.label])), [meta])
  const comparable = meta?.comparable_fields || []
  const editingId = initial && !initial.copy && initial.tab === 'mine' ? initial.id : null
  const [name, setName] = useState(initial ? (initial.copy ? `${initial.name} copy` : initial.name) : '')
  const [isPublic, setIsPublic] = useState(!!(editingId && initial?.isPublic))
  const [rows, setRows] = useState(() => (initial?.spec?.filters || []).filter((f) => !NOT_PICKABLE.has(f.key) && f.key !== 'security_type').map((f) => rowFromFilter(f, metaByKey)))
  // filters a builder row cannot show (a ranking, a list scope, a logic tree) ride along unchanged
  const carried = useMemo(() => (initial?.spec?.filters || []).filter((f) => NOT_PICKABLE.has(f.key) || f.key === 'security_type'), [initial])
  const [pickAnchor, setPickAnchor] = useState(null)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState(null)

  const filters = useMemo(() => rows.map((r) => filterFromRow(r, metaByKey)).filter(Boolean), [rows, metaByKey])
  const spec = useMemo(() => ({
    ...(initial?.spec || {}),
    filters: [...carried, ...filters],
    view: initial?.spec?.view || 'overview',
  }), [initial, carried, filters])
  const incomplete = rows.length - filters.length

  // live count while editing (debounced), plus the universe it is out of
  const [count, setCount] = useState(null)
  const [universe, setUniverse] = useState(null)
  const [counting, setCounting] = useState(false)
  const specStr = JSON.stringify({ f: spec.filters, r: spec.rank || null, l: spec.logic || null })
  useEffect(() => {
    let dead = false
    const t = setTimeout(async () => {
      setCounting(true)
      try {
        const out = await countScan({ filters: spec.filters, rank: spec.rank || undefined, logic: spec.logic || undefined })
        if (!dead) { setCount(out?.count ?? null); setErr(null) }
      } catch { if (!dead) setCount(null) }
      finally { if (!dead) setCounting(false) }
    }, 350)
    return () => { dead = true; clearTimeout(t) }
  }, [specStr]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let dead = false
    countScan({ filters: [] }).then((o) => { if (!dead) setUniverse(o?.count ?? null) }).catch(() => {})
    return () => { dead = true }
  }, [])

  const setRow = (uid, patch) => setRows((rs) => rs.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
  const addField = (f) => {
    setPickAnchor(null)
    const op = f.type === 'enum' ? 'in' : f.type === 'bool' ? 'eq' : 'gte'
    setRows((rs) => [...rs, { uid: nextUid(), key: f.key, op, min: '', max: '', value: f.type === 'bool' ? 1 : '', values: [], other: '' }])
  }
  const move = (uid, d) => setRows((rs) => {
    const i = rs.findIndex((r) => r.uid === uid), j = i + d
    if (i < 0 || j < 0 || j >= rs.length) return rs
    const out = [...rs]; [out[i], out[j]] = [out[j], out[i]]; return out
  })

  // criteria grouped by category, in the order the member added them
  const groups = useMemo(() => {
    const order = []
    const by = new Map()
    for (const r of rows) {
      const c = metaByKey[r.key]?.category || 'other'
      if (!by.has(c)) { by.set(c, []); order.push(c) }
      by.get(c).push(r)
    }
    return order.map((c) => ({ cat: c, label: catLabel[c] || 'Other', rows: by.get(c) }))
  }, [rows, metaByKey, catLabel])

  const canSave = name.trim() && filters.length > 0 && incomplete === 0 && !saving
  const save = async () => {
    if (!canSave) return
    setSaving(true); setErr(null)
    try {
      const rec = editingId
        ? await updateScan(editingId, { name: name.trim(), spec, is_public: isPublic })
        : await createScan(name.trim(), spec, isPublic)
      await refreshScanLibrary()
      onSaved?.({ ...minePick(rec), id: rec.id, isPublic: !!rec.is_public })
    } catch {
      setErr('Could not save this scan. Try again.')
    } finally { setSaving(false) }
  }

  if (!meta) return <div className={styles.loading}>Loading criteria…</div>

  return (
    <div className={styles.builder} data-guide="scanner.builder">
      <div className={styles.scroll}>
        <div className={styles.topRow}>
          <label className={styles.nameField}>
            <span className={styles.fieldLabel}>Scan name</span>
            <input autoFocus={!initial} className={styles.nameInput} placeholder="e.g. Growth leaders with liquidity" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </div>
        {initial?.spec?.rank && <div className={styles.carryNote}>This scan also ranks its results ({(initial.spec.rank.criteria || []).map((c) => metaByKey[c.key]?.label || c.key).join(', ')}{initial.spec.rank.top_n ? `, top ${initial.spec.rank.top_n}` : ''}). The ranking is kept.</div>}

        {groups.map((g) => (
          <section key={g.cat} className={styles.section}>
            <div className={styles.sectionLabel}>{g.label}</div>
            <div className={styles.card}>
              {g.rows.map((r) => {
                const m = metaByKey[r.key]
                if (!m) {
                  return (
                    <div key={r.uid} className={styles.row}>
                      <span className={styles.fieldName}>{r.key}</span>
                      <span className={styles.missing}>Not available here</span>
                      <span />
                      <button type="button" className={styles.remove} aria-label={`Remove ${r.key}`} onClick={() => setRows((rs) => rs.filter((x) => x.uid !== r.uid))}>×</button>
                    </div>
                  )
                }
                const ops = opsFor(m.type).map((o) => ({ value: o.op, label: o.label }))
                return (
                  <div key={r.uid} className={styles.row}>
                    <span className={styles.fieldName} title={m.description || m.label}>{m.label}</span>
                    <Choice label={`${m.label} condition`} value={r.op} options={ops} onChange={(op) => setRow(r.uid, { op })} />
                    <span className={styles.valueCell}>
                      <ValueEditor row={r} m={m} metaByKey={metaByKey} comparable={comparable} onChange={(p) => setRow(r.uid, p)} />
                    </span>
                    <span className={styles.rowBtns}>
                      <button type="button" className={styles.iconBtn} aria-label={`Move ${m.label} up`} onClick={() => move(r.uid, -1)}><UIcon name="chevronUp" size={12} gold={false} /></button>
                      <button type="button" className={styles.remove} aria-label={`Remove ${m.label}`} onClick={() => setRows((rs) => rs.filter((x) => x.uid !== r.uid))}>×</button>
                    </span>
                  </div>
                )
              })}
            </div>
          </section>
        ))}

        {!rows.length && (
          <div className={styles.emptyCard}>
            <div className={styles.emptyTitle}>Add the criteria a stock must meet</div>
            <div className={styles.emptyHint}>Combine anything UCT measures: market cap, EPS and sales growth, dollar volume, ADR %, RS, moving averages, patterns, earnings dates and more. Only stocks that meet every criterion make the list.</div>
          </div>
        )}

        <button type="button" className={styles.addBtn} data-guide="scanner.addCriteria" onClick={(e) => setPickAnchor(pickAnchor ? null : e.currentTarget)}>
          <UIcon name="plus" size={13} gold={false} /> Add criteria
        </button>
        {pickAnchor && <FieldPicker anchor={pickAnchor} meta={meta} onPick={addField} onClose={() => setPickAnchor(null)} />}
      </div>

      <div className={styles.foot}>
        <span className={styles.matchCount} aria-live="polite">
          {count == null ? (counting ? 'Counting…' : '—') : `${count.toLocaleString()} ${count === 1 ? 'stock matches' : 'stocks match'}`}
        </span>
        <span className={styles.matchOf}>
          {incomplete > 0 ? `${incomplete} ${incomplete === 1 ? 'criterion needs' : 'criteria need'} a value` : universe != null ? `of ${universe.toLocaleString()} · updates as you edit` : ''}
        </span>
        <span className={styles.grow} />
        {err && <span className={styles.err} role="alert">{err}</span>}
        <button type="button" className={styles.shareToggle} aria-pressed={isPublic} onClick={() => setIsPublic(!isPublic)}>
          <span className={`${styles.softSq}${isPublic ? ' ' + styles.softSqOn : ''}`} aria-hidden="true">{isPublic ? '✓' : ''}</span>
          Share with community
        </button>
        <button type="button" className={styles.ghost} onClick={onCancel}>Cancel</button>
        <button type="button" className={styles.primary} disabled={!canSave} onClick={save}
          title={!name.trim() ? 'Name the scan first' : !filters.length ? 'Add at least one criterion' : incomplete ? 'Finish every criterion' : undefined}>
          {saving ? 'Saving…' : editingId ? 'Save changes' : 'Save scan'}
        </button>
      </div>
    </div>
  )
}
