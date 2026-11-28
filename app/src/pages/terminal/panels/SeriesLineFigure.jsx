// The small line picture CAP, ECOS and NHNL share (seriesLineModel.js holds the numbers). One SVG as wide as
// the panel, the series' own words as its accessible name and again under it, and a muted axis line: the
// first point, the range and the last point. A second series is dashed and named in a legend.
import own from './seriesLine.module.css'

export default function SeriesLineFigure({ chart, title, words, fromText, rangeText, toText, legend = null, testId }) {
  if (!chart) return null
  return (
    <figure className={own.figure} data-testid={testId}>
      <span className={own.figTitle}>{title}</span>
      <svg className={own.chart} viewBox={`0 0 ${chart.w} ${chart.h}`} preserveAspectRatio="none" role="img" aria-label={words}>
        {chart.series.map((s, i) => (s.path
          ? <path key={s.key} className={`${own.line} ${i > 0 ? own.second : ''}`} d={s.path} vectorEffect="non-scaling-stroke" data-series={s.key} />
          : null))}
      </svg>
      <div className={own.axis} aria-hidden="true">
        <span>{fromText}</span>
        <span>{rangeText}</span>
        <span>{toText}</span>
      </div>
      {legend ? (
        <ul className={own.legend} aria-hidden="true">
          {legend.map((l, i) => <li key={l}><span className={`${own.key} ${i > 0 ? own.keySecond : ''}`} />{l}</li>)}
        </ul>
      ) : null}
      <p className={own.sub} data-testid={testId ? `${testId}-words` : undefined}>{words}</p>
    </figure>
  )
}
