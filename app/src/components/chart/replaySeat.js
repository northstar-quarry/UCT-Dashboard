// THE REPLAY STEP BAR'S SEAT, ONE PER CHART WIDGET (2027-01-02, `uct.press.replayDay`).
//
// A linked widget keeps two charts (useDoubleBuffer), and only the one shown holds the replay's controls: a ticker press that shows the
// other one takes the step bar down in one chart and puts it up in the other, in the same frame. To the member it is the same bar. Each
// chart would seat it by its own price scale (some pixels wider or narrower with the ticker's prices) and only after its first frame,
// and a bar just put up is bright for a frame before it knows that the pointer is elsewhere. So the widget keeps both for its charts.
export function createReplaySeat() {
  let at = null
  let hot = null
  return {
    /** The seat under `box` (the timeframe, the pane's size, the height of what stands below the bar): the one a chart of this widget took
     *  under the same box, else `own`, which is the seat from now on. */
    take(box, own) {
      if (!at || at.box !== box) at = { box, geom: own }
      return at.geom
    },
    /** The seat taken last, or null: where a bar stands until its chart has measured. */
    geom: () => at?.geom ?? null,
    /** Was the pointer over the chart when that was last known (null: nobody has said)? */
    hot: () => hot,
    setHot(v) { hot = !!v },
  }
}
