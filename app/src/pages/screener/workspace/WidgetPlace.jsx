// The end of a widget's page in Widget settings: another one like it, and whose tabs it is in.
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import css from './Workspace.module.css'

/** `hosts`: the widgets it can share a place with, [id, name]. */
export default function WidgetPlace({ tab, hosts, onDuplicate, onInto, onOut }) {
  return (
    <section className={css.place} aria-label="Place">
      <h3>Place</h3>
      {!tab && hosts.length > 0 && (
        <div>
          <span>Put in a tab of<small>shares that widget&apos;s place on the board</small></span>
          <ChoiceMenu ariaLabel="Put in a tab of" value="" options={[{ value: '', label: 'Choose a widget' }, ...hosts.map(([value, label]) => ({ value, label }))]} onChange={v => { if (v) onInto(v) }} />
        </div>
      )}
      {tab && <div><span>In a tab<small>it can have a place of its own</small></span><button type="button" onClick={onOut}>Take out of the tabs</button></div>}
      <div><span>Another one like it<small>with the same screen, columns and colors</small></span><button type="button" onClick={onDuplicate}>Duplicate</button></div>
    </section>
  )
}
