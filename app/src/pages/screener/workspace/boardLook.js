// The Screener boards wear the Charts board's look: they read and write the one the member set there
// (`charts_density`), so the two pages always match and a change on either is a change on both.
import { useMemo } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import {
  boardThemeOf, deleteLook, densityAttrs, gapFor, mergeDensity, resolveDensity, saveLook, savedLooksOf, setBoardTheme,
} from '../../charts/density/boardDensity'

export default function useBoardLook(merged) {
  const { prefs, setPrefMerged } = usePreferences()
  const stored = prefs?.charts_density
  return useMemo(() => {
    const density = resolveDensity(stored)
    const write = change => setPrefMerged('charts_density', change)
    return {
      density, attrs: densityAttrs(density), gap: gapFor(density, merged),
      look: {
        density, savedLooks: savedLooksOf(stored), boardTheme: boardThemeOf(stored),
        setDensity: change => write(mergeDensity(change)),
        setBoardTheme: theme => write(setBoardTheme(theme)),
        saveLook: name => write(saveLook(name, density)),
        deleteLook: id => write(deleteLook(id)),
      },
    }
  }, [stored, merged, setPrefMerged])
}
