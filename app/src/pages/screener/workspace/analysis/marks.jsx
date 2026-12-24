// Small things the pictures of a list have in common (widgets.jsx, MatchDays.jsx).
import UIcon from '../../../../components/ui/UIcon'
import css from './Analysis.module.css'

export const Down = () => <UIcon name="chevronDown" size={10} gold={false} />
export const Tip = ({ x, y, width, children }) => <div className={css.tip} style={{ top: y, ...(x > width / 2 ? { right: width - x + 12 } : { left: x + 12 }) }} aria-hidden="true">{children}</div>
