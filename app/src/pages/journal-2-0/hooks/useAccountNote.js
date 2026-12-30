// Which account a trade goes to, said after a form's title: "in Roth IRA". Nothing while there is only one: it could not go
// anywhere else.
import useJ2SelectedAccount from './useJ2SelectedAccount'

export default function useAccountNote(name) {
  const { accounts } = useJ2SelectedAccount()
  return name && accounts?.length > 1 ? `in ${name}` : null
}
