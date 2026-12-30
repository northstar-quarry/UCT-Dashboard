// Where a card in a note leads: a page of the app. `useNavigate` throws outside a router (a card drawn on its own), so the
// history is read directly.
import { useContext } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'

export default function useGoTo() {
  const history = useContext(UNSAFE_NavigationContext)?.navigator
  return (path) => (history ? history.push(path) : window.location.assign(path))
}
