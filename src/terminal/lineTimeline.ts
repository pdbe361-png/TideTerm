import type { IBuffer, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import { logicalStart } from './outputLines'

export type LineMetadata = { number: number; time?: number; continuation: boolean }
type Anchor = { marker: IMarker; number: number }
const anchorStep = 64
const scanLimit = 4096

export function lineNumberDigits(number: number) {
  return Math.max(2, String(Math.max(0, Math.floor(number))).length)
}

export function gutterColumns(showTime: boolean, showNumber: boolean, digits: number) {
  const time = showTime ? 70 : 0
  const number = showNumber ? Math.max(2, digits) * 7 + 2 : 0
  const fold = time || number ? 14 : 0
  const width = time + number + fold + Number(!!fold)
  return { time, number, fold, width }
}

export function displayTime(time: number | undefined) {
  if (time === undefined) return '·'
  const date = new Date(time)
  const value = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
  return '[' + value + ']'
}

// One marker per small group of logical lines. Individual timestamps stay in a
// bounded numeric table; a long log does not create a marker per physical row.
// xterm moves the group anchors when its scrollback wraps, trims or reflows.
export class LineTimeline implements IDisposable {
  private anchors: Anchor[] = []
  private times = new Map<number, number>()
  private highest = 0
  private subscriptions: IDisposable[]

  constructor(
    private term: Terminal,
    private now = Date.now,
  ) {
    this.seed()
    this.subscriptions = [
      term.onLineFeed(() => this.stamp(true)),
      term.onWriteParsed(() => this.stamp(false)),
    ]
  }

  get lastNumber() {
    return this.highest
  }

  private anchor(buffer: IBuffer, row: number, number: number) {
    const marker = this.term.registerMarker(row - buffer.baseY - buffer.cursorY)
    if (marker) this.anchors.push({ marker, number })
  }

  // If enabled after output already exists, number the available buffer without
  // assigning fabricated times to earlier rows.
  private seed() {
    const buffer = this.term.buffer.active
    if (buffer.type !== 'normal') return
    const cursor = buffer.baseY + buffer.cursorY
    for (let row = 0; row <= cursor; row++) {
      if (row && buffer.getLine(row)?.isWrapped) continue
      const number = ++this.highest
      if (number === 1 || (number - 1) % anchorStep === 0) this.anchor(buffer, row, number)
    }
  }

  private numberAt(buffer: IBuffer, row: number): number | undefined {
    let nearest: Anchor | undefined
    for (let i = this.anchors.length - 1; i >= 0; i--) {
      const anchor = this.anchors[i]
      if (anchor.marker.isDisposed) continue
      nearest = anchor
      if (anchor.marker.line <= row) break
    }
    if (!nearest || Math.abs(nearest.marker.line - row) > scanLimit) return
    let number = nearest.number
    if (nearest.marker.line <= row) {
      for (let y = nearest.marker.line + 1; y <= row; y++) {
        if (!buffer.getLine(y)?.isWrapped) number++
      }
    } else {
      for (let y = nearest.marker.line; y > row; y--) {
        if (!buffer.getLine(y)?.isWrapped) number--
      }
    }
    return number > 0 ? number : undefined
  }

  private stamp(completed: boolean) {
    const buffer = this.term.buffer.active
    if (buffer.type !== 'normal') return
    const cursor = buffer.baseY + buffer.cursorY
    const row = completed ? cursor - 1 : cursor
    if (row < 0) return
    if (!completed && !buffer.cursorX && !buffer.getLine(row)?.translateToString(true)) return
    const start = logicalStart(buffer, row)
    if (start === undefined) return
    const newest = this.anchors.at(-1)
    const known = this.numberAt(buffer, start)
    const number = known ?? this.highest + 1
    if (number > this.highest || !newest || newest.marker.isDisposed) {
      this.highest = Math.max(this.highest, number)
      if (!known || !newest || newest.marker.isDisposed || number - newest.number >= anchorStep) {
        this.anchors = this.anchors.filter((anchor) => !anchor.marker.isDisposed)
        this.anchor(buffer, start, number)
      }
    }
    if (!this.times.has(number)) this.times.set(number, this.now())
    const cutoff =
      this.highest - (this.term.options.scrollback || 0) - this.term.rows - anchorStep * 2
    // In the normal scrolling case at most one entry is discarded per line.
    for (const saved of this.times.keys()) {
      if (saved >= cutoff) break
      this.times.delete(saved)
    }
  }

  metadata(row: number): LineMetadata | undefined {
    const buffer = this.term.buffer.active
    if (buffer.type !== 'normal') return
    const first = logicalStart(buffer, row)
    if (first === undefined) return
    const number = this.numberAt(buffer, first)
    if (number === undefined || number > this.highest) return
    return { number, time: this.times.get(number), continuation: !!buffer.getLine(row)?.isWrapped }
  }

  visible(): (LineMetadata | undefined)[] {
    const buffer = this.term.buffer.active
    if (buffer.type !== 'normal') return []
    const rows: (LineMetadata | undefined)[] = []
    let previous: LineMetadata | undefined
    for (let i = 0; i < this.term.rows; i++) {
      const row = buffer.viewportY + i
      if (i && buffer.getLine(row)?.isWrapped && previous) {
        rows.push({ ...previous, continuation: true })
      } else {
        previous = this.metadata(row)
        rows.push(previous)
      }
    }
    return rows
  }

  dispose() {
    this.subscriptions.forEach((subscription) => subscription.dispose())
    this.anchors.forEach((anchor) => anchor.marker.dispose())
    this.anchors = []
    this.times.clear()
  }
}
