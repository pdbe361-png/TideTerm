// Measurements are local estimates of one isolated key and its next short
// response. Keep timing numbers only. Never retain input or output text.
type Sample = { first: number; parse: number; paint: number; total: number }
export type TimingReport = {
  count: number
  median: Sample
  p95: Sample
  local: { median: number; p95: number }
  jitter: number | null
  trend: { first: number; local: number; total: number }[]
}
export class InputTiming {
  private pending?: { start: number; arrival?: number; end?: number; parsed?: number }
  private samples: Sample[] = []
  private report?: TimingReport
  constructor(private now = () => performance.now()) {}
  cancel() {
    this.pending = undefined
  }
  clear() {
    this.cancel()
    this.samples = []
    this.report = undefined
  }
  begin() {
    const start = this.now()
    if (this.pending && start - this.pending.start < 5000) return
    this.pending = { start }
  }
  received(end: number, bytes: number) {
    const sample = this.pending
    if (!sample || sample.arrival !== undefined) return
    const t = this.now()
    if (bytes > 1024 || !bytes || t - sample.start > 5000) return this.cancel()
    sample.arrival = t
    sample.end = end
  }
  parsed(end: number) {
    const sample = this.pending
    if (sample?.end !== undefined && sample.parsed == null && end >= sample.end)
      sample.parsed = this.now()
  }
  rendered() {
    const sample = this.pending
    if (!sample || sample.arrival == null || sample.parsed == null) return
    const t = this.now()
    this.cancel()
    if (t - sample.start > 5000) return
    const value = {
      first: sample.arrival - sample.start,
      parse: sample.parsed - sample.arrival,
      paint: t - sample.parsed,
      total: t - sample.start,
    }
    this.samples.push(value)
    if (this.samples.length > 64) this.samples.shift()
    this.report = undefined
    return value
  }
  snapshot() {
    if (!this.samples.length || this.report) return this.report
    const round = (ms: number) => Math.round(ms * 10) / 10
    const percentile = (values: number[], fraction: number) =>
      round(values.sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1])
    const read = (percent: number) => {
      function get(rows: Sample[], field: keyof Sample) {
        return percentile(
          rows.map((s) => s[field]),
          percent,
        )
      }
      return {
        first: get(this.samples, 'first'),
        parse: get(this.samples, 'parse'),
        paint: get(this.samples, 'paint'),
        total: get(this.samples, 'total'),
      }
    }
    const trend = this.samples.map((s) => ({
      first: round(s.first),
      local: round(s.parse + s.paint),
      total: round(s.total),
    }))
    const changes = this.samples.slice(1).map((s, i) => Math.abs(s.first - this.samples[i].first))
    const local = this.samples.map((s) => s.parse + s.paint)
    return (this.report = {
      count: this.samples.length,
      median: read(0.5),
      p95: read(0.95),
      local: { median: percentile([...local], 0.5), p95: percentile(local, 0.95) },
      jitter: changes.length
        ? round(changes.reduce((sum, n) => sum + n, 0) / changes.length)
        : null,
      trend,
    })
  }
}
