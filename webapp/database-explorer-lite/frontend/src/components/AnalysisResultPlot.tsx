import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, RefreshCw, Plus, Trash2 } from 'lucide-react'
import { BACKEND } from '../config'
import { useUIStore } from '../store/uiStore'
import './AnalysisResultPlot.css'

/** Generic schema-v1 result contract (no scientific-method-specific fields). */
type Value = string | number | boolean | null
export type AnalysisTable = {
  id: string
  title: string
  columns: Array<{ name: string; type: 'number' | 'integer' | 'string' | 'boolean'; label?: string; unit?: string }>
  rows: Value[][]
}
type AnalysisSummary = {
  id: string
  title: string
  createdAt: string
  source?: { datasetId?: string; datasetFingerprint?: string; rowCount?: number } | null
  tableSummaries: Array<{ id: string; title: string; rowCount: number }>
}
type AnalysisDetail = AnalysisSummary & { tables: AnalysisTable[] }
type AxisSeries = { id: string; x: string; y: string; color?: string; connect?: boolean }
type BarPattern = 'solid' | 'horizontal' | 'vertical' | 'diagonal' | 'crosshatch' | 'dots'
type BarSeriesStyle = { label?: string; color?: string; pattern?: BarPattern }
type BarSeriesStyles = Record<string, BarSeriesStyle>
const BAR_PATTERNS: Array<{ value: BarPattern; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'horizontal', label: 'Horizontal lines' },
  { value: 'vertical', label: 'Vertical lines' },
  { value: 'diagonal', label: 'Diagonal lines' },
  { value: 'crosshatch', label: 'Crosshatch' },
  { value: 'dots', label: 'Dots' },
]
export type FullDataPlotKind = 'scatter-full' | 'hist-full'

const PLOT_COLORS = ['#38bdf8', '#fbbf24', '#34d399', '#c084fc', '#fb7185', '#7dd3fc', '#f472b6']
type PlotSize = { width: number; height: number }
type PlotTheme = { background: string; text: string; dim: string; muted: string; grid: string; axis: string }
const DEFAULT_PLOT_SIZE: PlotSize = { width: 900, height: 410 }
// Same CSS tokens as the ordinary scatter plot; resolved values also travel with SVG exports.
function readPlotTheme(): PlotTheme {
  const css = getComputedStyle(document.documentElement)
  const value = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    background: value('--color-bg', '#060810'),
    text: value('--color-text', '#dce8f5'),
    dim: value('--color-text-dim', '#b0c4d8'),
    muted: value('--color-text-muted', '#7a8fa8'),
    grid: value('--color-border', '#1c2538'),
    axis: value('--color-border-strong', '#253348'),
  }
}
const LEFT = 82
const RIGHT = 28
const TOP = 26
const BOTTOM = 67
const MAX_RENDER_POINTS = 6000

/** Display controls shared with the original scatter/histogram plot settings. */
type FullDataAppearance = {
  xLabel: string; yLabel: string
  xMin: string; xMax: string; yMin: string; yMax: string
  tickCount: number; tickDecimals: number; labelSize: number; tickLabelSize: number
  showXAxis: boolean; showYAxis: boolean; showTickLabels: boolean; showGrid: boolean
  backgroundColor: string; markerColor: string; markerSize: number; opacity: number
  barFillColor: string; barBorderColor: string; barOpacity: number
  binSize: string
}
const DEFAULT_APPEARANCE: FullDataAppearance = {
  xLabel: '', yLabel: '', xMin: '', xMax: '', yMin: '', yMax: '',
  tickCount: 5, tickDecimals: 3, labelSize: 15, tickLabelSize: 13,
  showXAxis: true, showYAxis: true, showTickLabels: true, showGrid: true,
  backgroundColor: '', markerColor: '#38bdf8', markerSize: 3.4, opacity: 0.72,
  barFillColor: '#38bdf8', barBorderColor: '#10141d', barOpacity: 0.87, binSize: '',
}
function appearanceDomain(computed: [number, number], minText: string, maxText: string): [number, number] {
  const lower = minText.trim() === '' ? computed[0] : Number(minText)
  const upper = maxText.trim() === '' ? computed[1] : Number(maxText)
  return Number.isFinite(lower) && Number.isFinite(upper) && lower < upper ? [lower, upper] : computed
}
function displayTick(v: number, decimals: number): string {
  return Number.isFinite(v) ? Number(v.toFixed(decimals)).toString() : ''
}

function finiteNumber(v: Value): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}
function fmt(v: number): string {
  if (!Number.isFinite(v)) return ''
  return (Math.abs(v) > 0 && Math.abs(v) < 0.001) || Math.abs(v) >= 10000 ? v.toExponential(2) : Number(v.toPrecision(4)).toString()
}
function domain(values: number[], includeZero = false): [number, number] {
  let min = Infinity, max = -Infinity
  for (const value of values) { if (value < min) min = value; if (value > max) max = value }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  const lo = includeZero ? Math.min(min, 0) : min
  const hi = includeZero ? Math.max(max, 0) : max
  const pad = Math.max((hi - lo) * 0.07, 1e-8)
  return [lo - (includeZero ? 0 : pad), hi + pad]
}
function resolveBarStyle(table: AnalysisTable, name: string, index: number, custom?: BarSeriesStyle): Required<BarSeriesStyle> {
  const fallbackColor = PLOT_COLORS[index % PLOT_COLORS.length]
  const color = custom?.color && /^#[0-9a-fA-F]{6}$/.test(custom.color) ? custom.color : fallbackColor
  const pattern = BAR_PATTERNS.some(entry => entry.value === custom?.pattern) ? custom!.pattern! : 'solid'
  return { color, pattern, label: custom?.label?.trim() || labelFor(table, name) }
}
function hatchInk(color: string): string {
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
  // Use a contrasting pattern so even equal-colored series remain distinguishable.
  const luminosity = rgb.reduce((sum, channel, i) => sum + (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i], 0)
  return luminosity > 0.45 ? '#1f2937' : '#ffffff'
}
function BarPatternGraphic({ pattern, ink }: { pattern: BarPattern; ink: string }) {
  if (pattern === 'dots') return <g fill={ink} opacity="0.85"><circle cx="3" cy="3" r="1.2"/><circle cx="9" cy="9" r="1.2"/></g>
  const lines = {
    horizontal: 'M0 4 H12 M0 10 H12',
    vertical: 'M4 0 V12 M10 0 V12',
    diagonal: 'M-3 12 L9 0 M3 12 L15 0',
    crosshatch: 'M0 4 H12 M0 10 H12 M4 0 V12 M10 0 V12',
    solid: '',
  }[pattern]
  return <path d={lines} stroke={ink} strokeWidth="1.3" opacity="0.8" fill="none"/>
}

function labelFor(table: AnalysisTable, name: string): string {
  const col = table.columns.find(c => c.name === name)
  return (col?.label || name) + (col?.unit ? ` (${col.unit})` : '')
}
function closestInitialSeries(table: AnalysisTable): AxisSeries[] {
  const numeric = table.columns.filter(c => c.type === 'number' || c.type === 'integer')
  if (numeric.length < 2) return []
  return [{ id: 's0', x: numeric[0].name, y: numeric[1].name }]
}

/** Axis/series are user selections, so these plotters can render ANY schema-v1 numerical tables. */
function ScatterChart({ table, series, diagonal, appearance: a, size, theme }: { table: AnalysisTable; series: AxisSeries[]; diagonal: boolean; appearance: FullDataAppearance; size: PlotSize; theme: PlotTheme }) {
  const WIDTH = size.width, HEIGHT = size.height
  const PLOT_WIDTH = Math.max(1, WIDTH - LEFT - RIGHT), PLOT_HEIGHT = Math.max(1, HEIGHT - TOP - BOTTOM)
  const columnIndices = new Map(table.columns.map((col, index) => [col.name, index]))
  const plots = series.map((s, idx) => {
    const xi = columnIndices.get(s.x) ?? -1
    const yi = columnIndices.get(s.y) ?? -1
    const points = xi < 0 || yi < 0 ? [] : table.rows.flatMap(row => {
      const x = finiteNumber(row[xi]); const y = finiteNumber(row[yi])
      return x === null || y === null ? [] : [{ x, y }]
    })
    // Deterministic thinning only for very large tables; all original rows remain stored.
    const step = Math.max(1, Math.ceil(points.length / MAX_RENDER_POINTS))
    return { ...s, color: s.color || PLOT_COLORS[idx % PLOT_COLORS.length], points: points.filter((_, i) => i % step === 0), total: points.length }
  })
  const validPlots = plots.filter(p => p.total > 0)
  if (!validPlots.length) return <div className="full-data-empty">Select numeric X and Y columns with finite values.</div>
  const allX = validPlots.flatMap(p => p.points.map(q => q.x))
  const allY = validPlots.flatMap(p => p.points.map(q => q.y))
  const [xLo, xHi] = appearanceDomain(domain(diagonal ? [...allX, ...allY] : allX), a.xMin, a.xMax)
  const [yLo, yHi] = appearanceDomain(domain(diagonal ? [...allX, ...allY] : allY), a.yMin, a.yMax)
  const px = (x: number) => LEFT + ((x - xLo) / (xHi - xLo)) * PLOT_WIDTH
  const py = (y: number) => TOP + (1 - (y - yLo) / (yHi - yLo)) * PLOT_HEIGHT
  const tickX = Array.from({ length: a.tickCount }, (_, i) => xLo + (xHi - xLo) * (i / (a.tickCount - 1)))
  const tickY = Array.from({ length: a.tickCount }, (_, i) => yLo + (yHi - yLo) * (i / (a.tickCount - 1)))
  const referenceStart = Math.max(xLo, yLo)
  const referenceEnd = Math.min(xHi, yHi)
  return <svg className="full-data-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} role="img" aria-label={`Scatter chart of ${table.title}`} xmlns="http://www.w3.org/2000/svg">
    <rect width={WIDTH} height={HEIGHT} fill={a.backgroundColor || theme.background} />
    {a.showXAxis && tickX.map((t, i) => <g key={`x${i}`}>
      {a.showGrid && <line x1={px(t)} x2={px(t)} y1={TOP} y2={TOP + PLOT_HEIGHT} stroke={theme.grid} />}
      {a.showTickLabels && <text x={px(t)} y={TOP + PLOT_HEIGHT + 24} textAnchor="middle" fill={theme.muted} fontSize={a.tickLabelSize}>{displayTick(t, a.tickDecimals)}</text>}
    </g>)}
    {a.showYAxis && tickY.map((t, i) => <g key={`y${i}`}>
      {a.showGrid && <line x1={LEFT} x2={LEFT + PLOT_WIDTH} y1={py(t)} y2={py(t)} stroke={theme.grid} />}
      {a.showTickLabels && <text x={LEFT - 10} y={py(t) + 4} textAnchor="end" fill={theme.muted} fontSize={a.tickLabelSize}>{displayTick(t, a.tickDecimals)}</text>}
    </g>)}
    {diagonal && referenceEnd >= referenceStart && <line x1={px(referenceStart)} y1={py(referenceStart)} x2={px(referenceEnd)} y2={py(referenceEnd)} stroke="#94a3b8" strokeWidth="2" strokeDasharray="8 6" />}
    {validPlots.map(p => {
      const visible = p.points.filter(q => q.x >= xLo && q.x <= xHi && q.y >= yLo && q.y <= yHi)
      // Lines are meaningful for ordered features/time series; never connect by table-row order.
      const ordered = p.connect ? [...visible].sort((u, v) => u.x - v.x) : []
      const path = ordered.map((q, i) => `${i === 0 ? 'M' : 'L'}${px(q.x)},${py(q.y)}`).join(' ')
      return <g key={p.id} opacity={a.opacity}>
        {p.connect && ordered.length > 1 && <path d={path} fill="none" stroke={p.color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />}
        {visible.map((q, i) => <circle key={i} cx={px(q.x)} cy={py(q.y)} r={a.markerSize} fill={p.color}><title>{`${p.x}: ${fmt(q.x)}; ${p.y}: ${fmt(q.y)}`}</title></circle>)}
      </g>
    })}
    {a.showXAxis && <><line x1={LEFT} y1={TOP + PLOT_HEIGHT} x2={LEFT + PLOT_WIDTH} y2={TOP + PLOT_HEIGHT} stroke={theme.axis} /><text x={LEFT + PLOT_WIDTH / 2} y={HEIGHT - 16} textAnchor="middle" fill={theme.text} fontSize={a.labelSize}>{a.xLabel || (validPlots.length === 1 ? labelFor(table, validPlots[0].x) : 'X value')}</text></>}
    {a.showYAxis && <><line x1={LEFT} y1={TOP} x2={LEFT} y2={TOP + PLOT_HEIGHT} stroke={theme.axis} /><text x="20" y={TOP + PLOT_HEIGHT / 2} textAnchor="middle" fill={theme.text} fontSize={a.labelSize} transform={`rotate(-90 20 ${TOP + PLOT_HEIGHT / 2})`}>{a.yLabel || (validPlots.length === 1 ? labelFor(table, validPlots[0].y) : 'Y value')}</text></>}
    <g transform={`translate(${LEFT + 14} ${TOP + 10})`}>{validPlots.map((p, i) => <g key={p.id} transform={`translate(0 ${i * 21})`}><circle cx="5" cy="-4" r="5" fill={p.color} /><text x="19" fill={theme.text} fontSize="13">{`${p.y} vs ${p.x}`}</text></g>)}{diagonal && <g transform={`translate(0 ${validPlots.length * 21})`}><line x1="0" x2="14" y1="-4" y2="-4" stroke="#94a3b8" strokeDasharray="4 3" /><text x="19" fill={theme.text} fontSize="13">y = x</text></g>}</g>
  </svg>
}

function HistogramChart({ table, category, values, mode, bins, appearance: a, barStyles, size, theme }: { table: AnalysisTable; category: string; values: string[]; mode: 'grouped' | 'frequency'; bins: number; appearance: FullDataAppearance; barStyles: BarSeriesStyles; size: PlotSize; theme: PlotTheme }) {
  const svgId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const WIDTH = size.width, HEIGHT = size.height
  const PLOT_WIDTH = Math.max(1, WIDTH - LEFT - RIGHT), PLOT_HEIGHT = Math.max(1, HEIGHT - TOP - BOTTOM)
  const nameToIndex = new Map(table.columns.map((c, i) => [c.name, i]))
  const cols = values.map(name => ({ name, index: nameToIndex.get(name) ?? -1 })).filter(v => v.index >= 0)
  if (!cols.length) return <div className="full-data-empty">Select one or more numeric series.</div>
  let groups: Array<{ label: string; vals: Array<number | null> }> = []
  const activeCols = mode === 'frequency' ? cols.slice(0, 1) : cols
  const activeStyles = activeCols.map((col, i) => resolveBarStyle(table, col.name, i, barStyles[col.name]))
  const legend = activeStyles.map(style => style.label)
  let valueLabel = 'Value'
  if (mode === 'frequency') {
    const allValues = table.rows.map(row => finiteNumber(row[cols[0].index])).filter((v): v is number => v !== null)
    const selectedMin = a.xMin.trim() === '' ? -Infinity : Number(a.xMin)
    const selectedMax = a.xMax.trim() === '' ? Infinity : Number(a.xMax)
    const valuesList = allValues.filter(v => v >= selectedMin && v <= selectedMax)
    if (valuesList.length) {
      let mn = Infinity, mx = -Infinity
      for (const value of valuesList) { if (value < mn) mn = value; if (value > mx) mx = value }
      const requestedSize = Number(a.binSize)
      const effectiveBins = a.binSize.trim() && Number.isFinite(requestedSize) && requestedSize > 0 && mx > mn ? Math.max(1, Math.min(5000, Math.ceil((mx - mn) / requestedSize))) : bins
      const step = mx === mn ? 1 : (mx - mn) / effectiveBins
      const counts = Array.from({ length: effectiveBins }, () => 0)
      for (const v of valuesList) counts[Math.min(effectiveBins - 1, Math.floor((v - mn) / step))]++
      groups = counts.map((count, i) => ({ label: `${fmt(mn + i * step)}`, vals: [count] }))
    }
    valueLabel = 'Frequency'
  } else {
    const ci = nameToIndex.get(category) ?? -1
    if (ci >= 0) {
      groups = table.rows.slice(0, 80).map((row, i) => ({
        label: row[ci] === null ? `(missing ${i + 1})` : String(row[ci]),
        vals: cols.map(col => finiteNumber(row[col.index])),
      }))
    }
  }
  if (!groups.length) return <div className="full-data-empty">This table has no values for the selected configuration.</div>
  const nSeries = activeCols.length
  const measurements = groups.flatMap(g => g.vals.filter((v): v is number => v !== null))
  if (!measurements.length) return <div className="full-data-empty">The selected series contain no finite numerical measurements.</div>
  const maxY = Math.max(1e-12, ...measurements.map(n => Math.max(0, n)))
  const minY = Math.min(0, ...measurements)
  const yTop = maxY + 0.08 * (maxY - minY)
  const [yLo, yHi] = appearanceDomain([minY, yTop], a.yMin, a.yMax)
  const py = (v: number) => TOP + (1 - (v - yLo) / (yHi - yLo)) * PLOT_HEIGHT
  const barSlot = PLOT_WIDTH / groups.length
  const groupWidth = Math.max(1, barSlot * 0.78)
  const barWidth = Math.max(0.8, groupWidth / nSeries)
  const ticks = Array.from({ length: a.tickCount }, (_, i) => yLo + (yHi - yLo) * i / (a.tickCount - 1))
  const stepLabel = Math.ceil(groups.length / 12)
  const fillFor = (si: number) => activeStyles[si].pattern === 'solid' ? activeStyles[si].color : `url(#${svgId}-hatch-${si})`
  return <svg className="full-data-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} role="img" aria-label={`${mode === 'grouped' ? 'Grouped bar' : 'Histogram'} chart of ${table.title}`} xmlns="http://www.w3.org/2000/svg">
    <defs>{activeStyles.map((style, si) => style.pattern !== 'solid' && <pattern key={si} id={`${svgId}-hatch-${si}`} patternUnits="userSpaceOnUse" width="12" height="12">
      <rect width="12" height="12" fill={style.color} />
      <BarPatternGraphic pattern={style.pattern} ink={hatchInk(style.color)} />
    </pattern>)}</defs>
    <rect width={WIDTH} height={HEIGHT} fill={a.backgroundColor || theme.background} />
    {a.showYAxis && ticks.map((t, i) => <g key={i}>
      {a.showGrid && <line x1={LEFT} x2={LEFT + PLOT_WIDTH} y1={py(t)} y2={py(t)} stroke={theme.grid} />}
      {a.showTickLabels && <text x={LEFT - 10} y={py(t) + 4} textAnchor="end" fill={theme.muted} fontSize={a.tickLabelSize}>{displayTick(t, a.tickDecimals)}</text>}
    </g>)}
    {groups.map((g, gi) => <g key={gi}>{g.vals.map((v, si) => {
      if (v === null) return null // A missing measurement is not a zero-height or zero-valued bar.
      const x = LEFT + gi * barSlot + (barSlot - groupWidth) / 2 + si * barWidth
      const top = py(Math.max(0, v)), bottom = py(Math.min(0, v))
      const clippedTop = Math.max(TOP, Math.min(TOP + PLOT_HEIGHT, Math.min(top, bottom)))
      const clippedBottom = Math.max(TOP, Math.min(TOP + PLOT_HEIGHT, Math.max(top, bottom)))
      if (clippedBottom <= clippedTop) return null
      return <rect key={si} x={x} y={clippedTop} width={Math.max(0.75, barWidth - 1.2)} height={clippedBottom - clippedTop} fill={fillFor(si)} stroke={a.barBorderColor} strokeWidth="0.5" opacity={a.barOpacity}><title>{`${g.label}: ${legend[si]} = ${fmt(v)}`}</title></rect>
    })}{a.showXAxis && a.showTickLabels && gi % stepLabel === 0 && <text x={LEFT + (gi + .5) * barSlot} y={TOP + PLOT_HEIGHT + 20} textAnchor="middle" fill={theme.muted} fontSize={a.tickLabelSize}>{g.label.length > 13 ? `${g.label.slice(0, 12)}…` : g.label}</text>}</g>)}
    {a.showXAxis && <><line x1={LEFT} y1={py(0)} x2={LEFT + PLOT_WIDTH} y2={py(0)} stroke={theme.axis} /><text x={LEFT + PLOT_WIDTH / 2} y={HEIGHT - 17} textAnchor="middle" fill={theme.text} fontSize={a.labelSize}>{a.xLabel || (mode === 'frequency' ? labelFor(table, cols[0].name) : labelFor(table, category))}</text></>}
    {a.showYAxis && <text x="20" y={TOP + PLOT_HEIGHT / 2} textAnchor="middle" transform={`rotate(-90 20 ${TOP + PLOT_HEIGHT / 2})`} fill={theme.text} fontSize={a.labelSize}>{a.yLabel || valueLabel}</text>}
    <g transform={`translate(${LEFT + 14} ${TOP + 10})`}>{legend.map((name, i) => <g key={`${i}-${name}`} transform={`translate(0 ${i * 21})`}><rect width="12" height="10" fill={fillFor(i)} stroke={a.barBorderColor} strokeWidth="0.5" /><text x="20" y="10" fill={theme.text} fontSize="13">{name}</text></g>)}</g>
  </svg>
}

type PersistedConfig = { resultId: string; tableId: string; series: AxisSeries[]; category: string; barValues: string[]; barStyles?: BarSeriesStyles; barMode: 'grouped' | 'frequency'; binCount: number; diagonal: boolean; showConfig: boolean; appearance: FullDataAppearance }
function readConfig(plotId: string): Partial<PersistedConfig> {
  try { return JSON.parse(sessionStorage.getItem(`amc-analysis-plot-${plotId}`) || '{}') } catch { return {} }
}
function nextSeriesId() { return `s${Math.random().toString(36).slice(2, 10)}` }

function saveSvg(svg: SVGSVGElement, title: string) {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60)}.svg`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

export default function AnalysisResultPlot({ plotId, kind, onRemove }: { plotId: string; kind: FullDataPlotKind; onRemove: () => void }) {
  const initialConfig = useRef(readConfig(plotId)).current
  const [summaries, setSummaries] = useState<AnalysisSummary[]>([])
  const [resultId, setResultId] = useState(initialConfig.resultId || '')
  const [result, setResult] = useState<AnalysisDetail | null>(null)
  const [tableId, setTableId] = useState(initialConfig.tableId || '')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [series, setSeries] = useState<AxisSeries[]>(initialConfig.series || [])
  const [category, setCategory] = useState(initialConfig.category || '')
  const [barValues, setBarValues] = useState<string[]>(initialConfig.barValues || [])
  const [barStyles, setBarStyles] = useState<BarSeriesStyles>(initialConfig.barStyles && typeof initialConfig.barStyles === 'object' ? initialConfig.barStyles : {})
  const [barMode, setBarMode] = useState<'grouped' | 'frequency'>(initialConfig.barMode || 'grouped')
  const [binCount, setBinCount] = useState(initialConfig.binCount || 12)
  const [diagonal, setDiagonal] = useState(initialConfig.diagonal || false)
  const [showConfig, setShowConfig] = useState(initialConfig.showConfig ?? true)
  const [showAppearance, setShowAppearance] = useState(false)
  const [appearance, setAppearance] = useState<FullDataAppearance>(() => {
    const saved = { ...DEFAULT_APPEARANCE, ...initialConfig.appearance }
    // Migrate the former hard-coded default so existing saved panels follow the selected theme.
    if (saved.backgroundColor.toLowerCase() === '#10141d') saved.backgroundColor = ''
    return saved
  })
  const changeAppearance = <K extends keyof FullDataAppearance>(key: K, value: FullDataAppearance[K]) => setAppearance(old => ({ ...old, [key]: value }))
  const changeBarStyle = (name: string, key: keyof BarSeriesStyle, value: string) => {
    setBarStyles(old => ({ ...old, [name]: { ...old[name], [key]: value } }))
  }
  const svgHost = useRef<HTMLDivElement>(null)
  const theme = useUIStore(state => state.theme)
  const [plotTheme, setPlotTheme] = useState<PlotTheme>(readPlotTheme)
  const [plotSize, setPlotSize] = useState<PlotSize>(DEFAULT_PLOT_SIZE)
  useEffect(() => { setPlotTheme(readPlotTheme()) }, [theme])
  useEffect(() => {
    const element = svgHost.current
    if (!element) return
    const resize = () => {
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const width = Math.max(1, Math.floor(rect.width))
      const height = Math.max(1, Math.floor(rect.height))
      setPlotSize(old => old.width === width && old.height === height ? old : { width, height })
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    try { sessionStorage.setItem(`amc-analysis-plot-${plotId}`, JSON.stringify({ resultId, tableId, series, category, barValues, barStyles, barMode, binCount, diagonal, showConfig, appearance })) } catch { /* private/locked storage: still works without persistence */ }
  }, [plotId, resultId, tableId, series, category, barValues, barStyles, barMode, binCount, diagonal, showConfig, appearance])

  useEffect(() => {
    const abort = new AbortController()
    setLoading(true); setError('')
    const readList = async () => {
      const response = await fetch(`${BACKEND}/analysis-results?limit=500`, { signal: abort.signal })
      if (!response.ok) throw new Error(`Cannot list analysis results (HTTP ${response.status})`)
      const data: { items?: AnalysisSummary[] } = await response.json()
      const items = Array.isArray(data.items) ? data.items : []
      if (abort.signal.aborted) return
      setSummaries(items)
      setResultId(previous => items.some(item => item.id === previous) ? previous : items[0]?.id ?? '')
      if (items.length === 0) setResult(null)
    }
    readList().catch(e => { if (!abort.signal.aborted) setError(e.message || String(e)) }).finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [reload])

  useEffect(() => {
    if (!resultId) { setResult(null); return }
    const abort = new AbortController()
    setResult(null); setLoading(true); setError('')
    fetch(`${BACKEND}/analysis-results/${encodeURIComponent(resultId)}`, { signal: abort.signal })
      .then(res => { if (!res.ok) throw new Error(`Cannot load analysis result (HTTP ${res.status})`); return res.json() as Promise<AnalysisDetail> })
      .then(data => { if (!abort.signal.aborted) { setResult(data); setTableId(previous => data.tables?.some(t => t.id === previous) ? previous : data.tables?.[0]?.id ?? '') } })
      .catch(e => { if (!abort.signal.aborted) setError(e.message || String(e)) })
      .finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [resultId, reload])

  const table = useMemo(() => result?.tables?.find(t => t.id === tableId) ?? null, [result, tableId])
  const numericCols = useMemo(() => table?.columns.filter(c => c.type === 'number' || c.type === 'integer') ?? [], [table])

  useEffect(() => {
    if (!table) return
    setSeries(previous => previous.length && previous.every(s => numericCols.some(c => c.name === s.x) && numericCols.some(c => c.name === s.y)) ? previous : closestInitialSeries(table))
    setCategory(previous => table.columns.some(c => c.name === previous) ? previous : table.columns.find(c => c.type === 'string')?.name || table.columns[0]?.name || '')
    setBarValues(previous => previous.length && previous.every(s => numericCols.some(c => c.name === s)) ? previous : numericCols.slice(0, 2).map(c => c.name))
  }, [table, numericCols])

  const changeSeries = useCallback((id: string, key: 'x' | 'y' | 'color' | 'connect', value: string | boolean) => {
    setSeries(old => old.map(s => s.id === id ? { ...s, [key]: value } : s))
  }, [])
  const heading = kind === 'scatter-full' ? '2D Scatter · Full Data' : 'Histogram · Full Data'
  const source = summaries.find(s => s.id === resultId)
  return <div className="full-data-panel">
    <div className="card-title card-drag-handle full-data-title">
      <span className="plot-title-label">{heading}</span>
      <span className="full-data-badge">Analysis tables</span>
      <div className="full-data-actions" onMouseDown={e => e.stopPropagation()}>
        <button className="btn-icon" onClick={() => setShowConfig(v => !v)} title={showConfig ? 'Hide plot controls' : 'Show plot controls'}>{showConfig ? 'Hide controls' : 'Controls'}</button>
        <button className="btn-icon" onClick={() => setShowAppearance(v => !v)} title="Plot display settings">{showAppearance ? 'Hide display' : 'Display'}</button>
        <button className="btn-icon" onClick={() => setReload(v => v + 1)} title="Refresh saved analyses"><RefreshCw size={14} /></button>
        <button className="btn-icon" title="Download vector SVG" disabled={!table} onClick={() => { const svg = svgHost.current?.querySelector('svg'); if (svg) saveSvg(svg, `${result?.title || 'analysis'}_${table?.id || 'plot'}`) }}><Download size={14} /></button>
        <button className="btn-close" title="Remove plot" aria-label="Remove full-data plot" onClick={() => { try { sessionStorage.removeItem(`amc-analysis-plot-${plotId}`) } catch {} onRemove() }}>×</button>
      </div>
    </div>
    {showConfig && <div className="full-data-controls" onMouseDown={e => e.stopPropagation()}>
      <div className="full-data-control-row">
        <label>Analysis result <select value={resultId} onChange={e => setResultId(e.target.value)} disabled={!summaries.length}>{summaries.map(item => <option key={item.id} value={item.id}>{item.title} · {item.id.slice(0, 8)}</option>)}</select></label>
        <label>Result table <select value={tableId} onChange={e => setTableId(e.target.value)} disabled={!result}>{result?.tables?.map(t => <option key={t.id} value={t.id}>{t.title} ({t.rows.length})</option>)}</select></label>
        {kind === 'hist-full' && <label>Style <select value={barMode} onChange={e => setBarMode(e.target.value as 'grouped' | 'frequency')}><option value="grouped">Grouped bars</option><option value="frequency">Histogram</option></select></label>}
      </div>
      {kind === 'scatter-full' && <>
        {series.map((s, i) => <div className="full-data-control-row full-data-series-row" key={s.id}>
          <input className="full-data-series-color" type="color" aria-label={`Color for series ${i + 1}`} title="Click to choose a series color" value={s.color || PLOT_COLORS[i % PLOT_COLORS.length]} onChange={e => changeSeries(s.id, 'color', e.target.value)} />
          <label>X <select value={s.x} onChange={e => changeSeries(s.id, 'x', e.target.value)}>{numericCols.map(c => <option value={c.name} key={c.name}>{c.label || c.name}</option>)}</select></label>
          <label>Y <select value={s.y} onChange={e => changeSeries(s.id, 'y', e.target.value)}>{numericCols.map(c => <option value={c.name} key={c.name}>{c.label || c.name}</option>)}</select></label>
          <label className="full-data-series-connect" title="Connect in increasing X order (best for ordered data such as feature indices)"><input type="checkbox" checked={!!s.connect} onChange={e => changeSeries(s.id, 'connect', e.target.checked)} /> Line</label>
          <select className="full-data-series-preset" title="Quick color presets" aria-label={`Color presets for series ${i + 1}`} value={PLOT_COLORS.includes(s.color || PLOT_COLORS[i % PLOT_COLORS.length]) ? (s.color || PLOT_COLORS[i % PLOT_COLORS.length]) : 'custom'} onChange={e => { if (e.target.value !== 'custom') changeSeries(s.id, 'color', e.target.value) }}>
            {!PLOT_COLORS.includes(s.color || PLOT_COLORS[i % PLOT_COLORS.length]) && <option value="custom">Custom</option>}
            {PLOT_COLORS.map((color, n) => <option key={color} value={color}>{['Blue', 'Yellow', 'Green', 'Purple', 'Pink', 'Sky', 'Rose'][n]}</option>)}
          </select>
          <button className="btn-icon" onClick={() => setSeries(old => old.filter(o => o.id !== s.id))} title="Remove series"><Trash2 size={13} /></button>
        </div>)}
        <div className="full-data-inline"><button className="btn-action" disabled={numericCols.length < 2 || series.length >= 7} onClick={() => setSeries(old => [...old, { id: nextSeriesId(), x: numericCols[0].name, y: numericCols[1].name, color: PLOT_COLORS[old.length % PLOT_COLORS.length], connect: false }])}><Plus size={13} /> Add X/Y series</button><label><input type="checkbox" checked={diagonal} onChange={e => setDiagonal(e.target.checked)} /> Reference y = x</label></div>
      </>}
      {kind === 'hist-full' && <div className="full-data-control-row">
        {barMode === 'grouped' && <label>Category <select value={category} onChange={e => setCategory(e.target.value)}>{table?.columns.map(c => <option key={c.name} value={c.name}>{c.label || c.name}</option>)}</select></label>}
        <label>Series <select multiple size={Math.min(4, Math.max(2, numericCols.length))} value={barValues} onChange={e => setBarValues(Array.from(e.target.selectedOptions, o => o.value))}>{numericCols.map(c => <option value={c.name} key={c.name}>{c.label || c.name}</option>)}</select></label>
        {barMode === 'frequency' && <label>Bins <input type="number" min="2" max="80" value={binCount} onChange={e => setBinCount(Math.max(2, Math.min(80, Number(e.target.value) || 12)))} /></label>}
      </div>}
    </div>}
    {showAppearance && <div className="full-data-controls" onMouseDown={e => e.stopPropagation()}>
      <div className="full-data-control-row"><strong>Graphical view</strong>
        <label title="When enabled, the background automatically follows the active application theme"><input type="checkbox" checked={!appearance.backgroundColor} onChange={e => changeAppearance('backgroundColor', e.target.checked ? '' : plotTheme.background)} /> Theme background</label>
        <label>Custom background <input type="color" value={appearance.backgroundColor || plotTheme.background} onChange={e => changeAppearance('backgroundColor', e.target.value)} /></label>
        <label><input type="checkbox" checked={appearance.showXAxis} onChange={e => changeAppearance('showXAxis', e.target.checked)} /> X axis</label>
        <label><input type="checkbox" checked={appearance.showYAxis} onChange={e => changeAppearance('showYAxis', e.target.checked)} /> Y axis</label>
        <label><input type="checkbox" checked={appearance.showGrid} onChange={e => changeAppearance('showGrid', e.target.checked)} /> Grid</label>
        <label><input type="checkbox" checked={appearance.showTickLabels} onChange={e => changeAppearance('showTickLabels', e.target.checked)} /> Tick labels</label>
      </div>
      <div className="full-data-control-row">
        <label>Tick count <input type="number" min="2" max="15" value={appearance.tickCount} onChange={e => changeAppearance('tickCount', Math.max(2, Math.min(15, Number(e.target.value) || 5)))} /></label>
        <label>Tick decimals <input type="number" min="0" max="12" value={appearance.tickDecimals} onChange={e => changeAppearance('tickDecimals', Math.max(0, Math.min(12, Number(e.target.value) || 0)))} /></label>
        <label>Label size <input type="number" min="6" max="48" value={appearance.labelSize} onChange={e => changeAppearance('labelSize', Math.max(6, Math.min(48, Number(e.target.value) || 15)))} /></label>
        <label>Tick size <input type="number" min="6" max="48" value={appearance.tickLabelSize} onChange={e => changeAppearance('tickLabelSize', Math.max(6, Math.min(48, Number(e.target.value) || 13)))} /></label>
      </div>
      <div className="full-data-control-row">
        <label>X label <input type="text" placeholder="Automatic" value={appearance.xLabel} onChange={e => changeAppearance('xLabel', e.target.value)} /></label>
        <label>Y label <input type="text" placeholder="Automatic" value={appearance.yLabel} onChange={e => changeAppearance('yLabel', e.target.value)} /></label>
        <label>X min <input type="number" step="any" placeholder="Auto" disabled={kind === 'hist-full' && barMode === 'grouped'} title={kind === 'hist-full' && barMode === 'grouped' ? 'Grouped bars use categories rather than a numeric X range' : undefined} value={appearance.xMin} onChange={e => changeAppearance('xMin', e.target.value)} /></label>
        <label>X max <input type="number" step="any" placeholder="Auto" disabled={kind === 'hist-full' && barMode === 'grouped'} title={kind === 'hist-full' && barMode === 'grouped' ? 'Grouped bars use categories rather than a numeric X range' : undefined} value={appearance.xMax} onChange={e => changeAppearance('xMax', e.target.value)} /></label>
        <label>Y min <input type="number" step="any" placeholder="Auto" value={appearance.yMin} onChange={e => changeAppearance('yMin', e.target.value)} /></label>
        <label>Y max <input type="number" step="any" placeholder="Auto" value={appearance.yMax} onChange={e => changeAppearance('yMax', e.target.value)} /></label>
      </div>
      {kind === 'scatter-full' ? <div className="full-data-control-row"><strong>Markers</strong>
        <span className="full-data-control-help">Choose each series color by clicking the colored dot next to X.</span>
        <label>Size <input type="number" min="1" max="24" step="0.5" value={appearance.markerSize} onChange={e => changeAppearance('markerSize', Math.max(1, Math.min(24, Number(e.target.value) || 3.4)))} /></label>
        <label>Opacity <input type="range" min="0.1" max="1" step="0.05" value={appearance.opacity} onChange={e => changeAppearance('opacity', Number(e.target.value))} /></label>
      </div> : <>
        <div className="full-data-control-row"><strong>Bars</strong>
          <span className="full-data-control-help">Each selected series can have a different color, fill pattern, and legend name.</span>
          <label>Border <input type="color" value={appearance.barBorderColor} onChange={e => changeAppearance('barBorderColor', e.target.value)} /></label>
          <label>Opacity <input type="range" min="0.05" max="1" step="0.05" value={appearance.barOpacity} onChange={e => changeAppearance('barOpacity', Number(e.target.value))} /></label>
          {barMode === 'frequency' && <label>Bin size <input type="number" min="0" step="any" placeholder="Automatic" value={appearance.binSize} onChange={e => changeAppearance('binSize', e.target.value)} /></label>}
        </div>
        {table && (barMode === 'frequency' ? barValues.slice(0, 1) : barValues).map((name, i) => {
          const barStyle = resolveBarStyle(table!, name, i, barStyles[name])
          return <div className="full-data-control-row full-data-bar-series-row" key={name}>
            <span className="full-data-bar-series-name" title={name}>{name}</span>
            <label>Color <input type="color" aria-label={`Fill color for ${name}`} value={barStyle.color} onChange={e => changeBarStyle(name, 'color', e.target.value)} /></label>
            <label>Pattern <select aria-label={`Fill pattern for ${name}`} value={barStyle.pattern} onChange={e => changeBarStyle(name, 'pattern', e.target.value)}>{BAR_PATTERNS.map(pattern => <option key={pattern.value} value={pattern.value}>{pattern.label}</option>)}</select></label>
            <label>Legend <input type="text" aria-label={`Legend name for ${name}`} placeholder={labelFor(table!, name)} value={barStyles[name]?.label ?? ''} onChange={e => changeBarStyle(name, 'label', e.target.value)} /></label>
          </div>
        })}
      </>}
      <div className="full-data-control-row"><button className="btn-action" onClick={() => { setAppearance({ ...DEFAULT_APPEARANCE }); setBarStyles({}) }}>Reset display settings</button></div>
    </div>}
    <div className="full-data-plot" ref={svgHost}>
      {error && <div className="full-data-empty">{error}. Check the backend and refresh.</div>}
      {!error && loading && <div className="full-data-empty">Loading saved analyses…</div>}
      {!error && !loading && !source && <div className="full-data-empty">No saved analysis results. Create an analysis result through a plugin or POST /analysis-results, then refresh.</div>}
      {!error && !loading && table && (kind === 'scatter-full' ? <ScatterChart table={table} series={series} diagonal={diagonal} appearance={appearance} size={plotSize} theme={plotTheme} /> : <HistogramChart table={table} category={category} values={barValues} mode={barMode} bins={binCount} appearance={appearance} barStyles={barStyles} size={plotSize} theme={plotTheme} />)}
    </div>
    <div className="full-data-footer"><span>{table ? `${table.rows.length.toLocaleString()} rows · ${table.columns.length} columns` : 'No table selected'}</span>{source && <span title={source.source?.datasetFingerprint || ''}>Source: {source.source?.datasetId || 'not specified'} · {source.createdAt?.slice(0, 10) || ''}</span>}{table && kind === 'scatter-full' && table.rows.length > MAX_RENDER_POINTS && <span>Large series may be thinned for display (full table preserved)</span>}{table && kind === 'hist-full' && barMode === 'grouped' && table.rows.length > 80 && <span>Grouped bars show first 80 rows</span>}</div>
  </div>
}
