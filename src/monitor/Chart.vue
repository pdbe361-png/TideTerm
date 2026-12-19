<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { uiText } from '../i18n'
import { formatPercent, formatRate, type Metric, type Point } from './model'

type Series = { key: Metric; label: string; color: string }
const props = defineProps<{
  title: string
  points: Point[]
  series: Series[]
  mode: 'percent' | 'rate' | 'ms' | 'number'
}>()
const canvas = ref<HTMLCanvasElement>()
const latest = computed(() => props.points.at(-1))
let observer: ResizeObserver | undefined
let theme: MutationObserver | undefined

function label(value: number | null | undefined) {
  if (value == null) return '—'
  if (props.mode === 'percent') return formatPercent(value)
  if (props.mode === 'rate') return formatRate(value)
  return props.mode === 'ms' ? Math.round(value) + ' ms' : value.toFixed(2)
}

function paint() {
  const element = canvas.value
  if (!element) return
  const width = element.clientWidth,
    height = element.clientHeight
  if (width < 40 || height < 40) return
  const dpr = window.devicePixelRatio || 1
  element.width = Math.round(width * dpr)
  element.height = Math.round(height * dpr)
  const ctx = element.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const css = getComputedStyle(element)
  const soft = css.getPropertyValue('--soft').trim() || '#96a7bb'
  const line = css.getPropertyValue('--line').trim() || '#25303e'
  const points = props.points
  const values = points
    .flatMap((point) => props.series.map((series) => point[series.key]))
    .filter((value): value is number => value !== null && Number.isFinite(value))
  const peak = Math.max(0, ...values)
  const order = 10 ** Math.floor(Math.log10(Math.max(peak / 2, 1)))
  const minimum = props.mode === 'rate' ? 1024 : props.mode === 'ms' ? 2 : 1
  const max = props.mode === 'percent' ? 100 : Math.max(minimum, Math.ceil(peak / order) * order)
  const left = props.mode === 'rate' ? 77 : 56,
    right = width - 13,
    top = 10,
    bottom = height - 24
  const chartWidth = Math.max(1, right - left)
  const start = points[0]?.time ?? Date.now(),
    end = points.at(-1)?.time ?? start
  const x = (time: number) =>
    left + (end === start ? chartWidth * 0.5 : (chartWidth * (time - start)) / (end - start))
  const y = (value: number) => bottom - Math.min(1, value / max) * (bottom - top)
  ctx.lineWidth = 1
  ctx.font = '11px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = soft
  ctx.strokeStyle = line
  ctx.textAlign = 'right'
  for (let i = 0; i <= 2; i++) {
    const tick = (max * i) / 2
    const row = y(tick)
    ctx.beginPath()
    ctx.moveTo(left, row)
    ctx.lineTo(right, row)
    ctx.stroke()
    ctx.fillText(label(tick), left - 6, row)
  }
  if (!values.length) {
    ctx.textAlign = 'center'
    ctx.fillText(uiText('等待有效采样'), (left + right) / 2, (top + bottom) / 2)
    return
  }
  const timeText = (time: number) =>
    new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillText(timeText(start), left, height - 5)
  if (start !== end) {
    ctx.textAlign = 'right'
    ctx.fillText(timeText(end), right, height - 5)
  }
  const swatches = element.parentElement?.querySelectorAll<HTMLElement>('.chart-values i')
  for (const [index, series] of props.series.entries()) {
    // CSS resolves light-dark() and theme variables for the legend. Canvas
    // needs the resolved RGB color as its drawing color.
    const swatch = swatches?.[index]
    const color = swatch ? getComputedStyle(swatch).backgroundColor : series.color
    ctx.strokeStyle = ctx.fillStyle = color
    ctx.lineWidth = 1.7
    ctx.lineJoin = 'round'
    let drawing = false
    let lastPoint: { x: number; y: number } | undefined
    ctx.beginPath()
    for (const point of points) {
      const v = point[series.key]
      if (v == null || !Number.isFinite(v)) {
        drawing = false
        continue
      }
      const px = x(point.time),
        py = y(v)
      if (drawing) ctx.lineTo(px, py)
      else ctx.moveTo(px, py)
      drawing = true
      lastPoint = { x: px, y: py }
    }
    ctx.stroke()
    if (lastPoint) {
      ctx.beginPath()
      ctx.arc(lastPoint.x, lastPoint.y, 2.4, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
}

watch(() => [props.points.length, latest.value?.time, props.title], paint, { flush: 'post' })
onMounted(() => {
  if (!canvas.value) return
  observer = new ResizeObserver(paint)
  observer.observe(canvas.value)
  theme = new MutationObserver(paint)
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-ui-theme', 'lang'],
  })
  paint()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  theme?.disconnect()
})
</script>

<template>
  <section class="monitor-chart">
    <h4>{{ uiText(title) }}</h4>
    <div class="chart-values">
      <span v-for="item in series" :key="item.key">
        <i :style="{ backgroundColor: `var(${item.color}, ${item.color})` }" />
        {{ uiText(item.label) }}
        <b>{{ label(latest?.[item.key]) }}</b>
      </span>
    </div>
    <canvas ref="canvas" role="img" :aria-label="uiText(title)" />
  </section>
</template>

<style scoped>
.monitor-chart {
  min-width: 0;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 9px;
  padding: 10px 10px 4px;
}
.monitor-chart h4 {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 650;
}
.chart-values {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 11px;
  color: var(--soft);
  min-height: 25px;
}
.chart-values span {
  display: flex;
  align-items: center;
  gap: 4px;
}
.chart-values b {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.chart-values i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}
canvas {
  width: 100%;
  height: 133px;
  display: block;
}
</style>
