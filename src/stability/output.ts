// One parse in flight per terminal. Advance the backend byte offset only after
// xterm has accepted that whole batch. The Rust sender already has a 512 KiB cap.
export function lineBudget(requested: number, tabs: number, cols: number) {
  const count = Math.max(1, tabs)
  return Math.min(
    requested,
    Math.max(100, Math.floor(Math.min(120000, 12000000 / Math.max(80, cols)) / count)),
  )
}

// At most two hidden terminals parse concurrently. Pending terminals return to
// the end of the queue after each batch, and a visible terminal can bypass it.
class BackgroundParser {
  private waiting = new Map<object, { due: number; run: (release: () => void) => void }>()
  private active = 0
  private timer?: ReturnType<typeof setTimeout>

  enqueue(owner: object, run: (release: () => void) => void) {
    this.waiting.set(owner, { due: performance.now() + 48, run })
    this.arm()
  }

  cancel(owner: object) {
    if (this.waiting.delete(owner)) this.arm()
  }

  private arm() {
    clearTimeout(this.timer)
    this.timer = undefined
    const first = this.waiting.values().next().value
    if (this.active < 2 && first) {
      this.timer = setTimeout(
        () => this.dispatch(),
        Math.ceil(Math.max(0, first.due - performance.now())),
      )
    }
  }

  private dispatch() {
    this.timer = undefined
    while (this.active < 2) {
      const first = this.waiting.entries().next().value
      if (!first || first[1].due > performance.now()) break
      const [owner, job] = first
      this.waiting.delete(owner)
      this.active++
      let released = false
      job.run(() => {
        if (released) return
        released = true
        this.active--
        this.arm()
      })
    }
    this.arm()
  }
}
const background = new BackgroundParser()

export class OutputQueue {
  private chunks: Uint8Array[] = []
  private head = 0
  private consumed = 0
  private written = 0
  private sending = false
  private closed = false
  private sliceStart = 0
  private fastBatches = 0
  private fastBytes = 0
  private visibleBatch = 128 * 1024
  private urgent = false
  private timer?: ReturnType<typeof setTimeout>
  private backgroundWaiting = false
  private releaseBackground?: () => void
  queued = 0
  peak = 0
  latency = 0
  constructor(
    private visible: () => boolean,
    private write: (data: Uint8Array, ack: () => void) => void,
    private acknowledge: (end: number) => void,
  ) {}
  push(data: Uint8Array) {
    if (this.closed || !data.length) return
    this.chunks.push(data)
    this.queued += data.length
    this.peak = Math.max(this.peak, this.queued)
    this.schedule()
  }
  foreground() {
    clearTimeout(this.timer)
    this.timer = undefined
    background.cancel(this)
    this.backgroundWaiting = false
    this.schedule()
  }
  private eligible(now: number) {
    if (now - this.sliceStart >= 8) {
      this.sliceStart = now
      this.fastBatches = 0
      this.fastBytes = 0
    }
    return this.queued <= 4096 && this.fastBatches < 8 && this.fastBytes + this.queued <= 16384
  }
  private schedule() {
    if (
      this.closed ||
      this.sending ||
      !this.chunks.length ||
      this.timer != null ||
      this.urgent ||
      this.backgroundWaiting
    )
      return
    const visible = this.visible()
    if (visible && this.eligible(performance.now())) {
      // A zero-delay timer can miss a frame even when the echo already arrived.
      this.urgent = true
      queueMicrotask(() => {
        this.urgent = false
        if (this.closed) return
        // A burst arriving in the same turn can change a small echo into a log batch.
        if (!this.visible() || this.queued > 4096 || this.fastBytes + this.queued > 16384)
          return this.schedule()
        this.fastBatches++
        this.fastBytes += this.queued
        this.drain()
      })
      return
    }
    if (!visible) {
      this.backgroundWaiting = true
      background.enqueue(this, (release) => {
        this.backgroundWaiting = false
        if (this.closed) {
          release()
          return
        }
        this.releaseBackground = release
        this.drain()
      })
      return
    }
    // Always yield on sustained output, including streams made of tiny packets.
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.visible()) return this.schedule()
      this.sliceStart = performance.now()
      this.fastBatches = 0
      this.fastBytes = 0
      this.drain()
    }, 0)
  }
  private drain() {
    this.timer = undefined
    if (this.closed || this.sending) return
    const start = performance.now()
    const visible = this.visible()
    const buffer = new Uint8Array(Math.min(this.queued, visible ? this.visibleBatch : 64 * 1024))
    let pos = 0
    while (pos < buffer.length) {
      const first = this.chunks[this.head]
      const take = Math.min(buffer.length - pos, first.length - this.consumed)
      buffer.set(first.subarray(this.consumed, this.consumed + take), pos)
      pos += take
      this.consumed += take
      if (this.consumed === first.length) {
        this.head++
        this.consumed = 0
      }
    }
    this.chunks.splice(0, this.head)
    this.head = 0
    this.sending = true
    this.write(buffer, () => {
      if (this.closed) return
      this.sending = false
      this.releaseBackground?.()
      this.releaseBackground = undefined
      const elapsed = performance.now() - start
      this.latency = Math.round(elapsed)
      // Use smaller parser slices when a large foreground batch is taking
      // longer than roughly one frame. Restore throughput on fast batches.
      if (visible && pos >= 32 * 1024) {
        if (elapsed > 18) this.visibleBatch = Math.max(32 * 1024, this.visibleBatch / 2)
        else if (elapsed < 7) this.visibleBatch = Math.min(128 * 1024, this.visibleBatch * 2)
      }
      this.queued -= pos
      this.written += pos
      this.acknowledge(this.written)
      this.schedule()
    })
  }
  dispose() {
    this.closed = true
    clearTimeout(this.timer)
    background.cancel(this)
    this.backgroundWaiting = false
    this.releaseBackground?.()
    this.releaseBackground = undefined
    this.chunks.length = 0
    this.queued = 0
  }
}
