type Update = { available: boolean; version?: string }

const retryIntervals = [5_000, 15_000, 60_000]
const checkInterval = 30 * 60_000

// One in-flight check and one timer per window. Ignore responses from a previous
// online/unlocked generation and keep an already confirmed badge on transient errors.
export class ReleaseNotice {
  private active = false
  private enabled = false
  private disposed = false
  private inFlight = false
  private generation = 0
  private failures = 0
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private check: () => Promise<Update>,
    private publish: (version: string) => void,
  ) {}

  configure(enabled: boolean, eligible: boolean) {
    if (this.disposed) return
    const active = enabled && eligible
    if (this.active === active && this.enabled === enabled) return
    this.enabled = enabled
    this.active = active
    if (!enabled) this.publish('')
    this.generation++
    this.failures = 0
    clearTimeout(this.timer)
    if (active) void this.run()
  }

  private async run() {
    if (!this.active || this.inFlight || this.disposed) return
    this.inFlight = true
    const generation = this.generation
    let delay = checkInterval
    try {
      const update = await this.check()
      if (generation === this.generation) {
        this.failures = 0
        this.publish(update.available && update.version ? update.version : '')
      }
    } catch {
      if (generation === this.generation) {
        delay = retryIntervals[this.failures] ?? checkInterval
        this.failures = Math.min(retryIntervals.length, this.failures + 1)
      }
    } finally {
      this.inFlight = false
      if (this.active && !this.disposed) {
        this.timer = setTimeout(() => void this.run(), generation === this.generation ? delay : 0)
      }
    }
  }

  dispose() {
    this.disposed = true
    this.active = false
    this.generation++
    clearTimeout(this.timer)
  }
}
