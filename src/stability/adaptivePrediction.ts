// Hysteresis avoids switching during minor or isolated delays. Observations
// are numerical input response times, with the heartbeat as a startup estimate.
export class AdaptivePrediction {
  active = false
  private slow = 0
  private fast = 0
  private measured = false

  reset(heartbeat?: number) {
    this.active = Number.isFinite(heartbeat) && heartbeat! >= 150
    this.slow = this.fast = 0
    this.measured = false
  }

  heartbeat(ms: number) {
    if (!this.measured) this.reset(ms)
    return this.active
  }

  sample(ms: number) {
    if (!Number.isFinite(ms) || ms < 0 || ms > 5000) return this.active
    this.measured = true
    this.slow = ms >= 150 ? this.slow + 1 : 0
    this.fast = ms <= 70 ? this.fast + 1 : 0
    if (this.slow >= 2) this.active = true
    if (this.fast >= 3) this.active = false
    return this.active
  }
}
