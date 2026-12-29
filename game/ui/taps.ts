import { DT } from '../sim/flight'

/** A press that starts and ends between two animation frames would otherwise
 * never reach the simulation. Replay its duration in the current catch-up
 * ticks only. A held input already sampled by physics needs no extra time. */
export class TapBuffer {
  private started = new Map<string, number>()
  private ticks = new Map<string, number>()
  begin(code: string, ms: number) {
    this.started.set(code, ms)
    this.ticks.delete(code)
  }
  end(code: string, ms?: number) {
    const since = this.started.get(code)
    this.started.delete(code)
    if (since === undefined || ms === undefined) return false
    this.ticks.set(code, Math.max(1, Math.round((ms - since) / (1000 * DT))))
    return true
  }
  has(code: string) {
    return this.ticks.has(code)
  }
  sampled(remaining: number) {
    if (this.started.size) this.started.clear()
    if (!this.ticks.size) return
    for (const [code, count] of this.ticks) {
      if (remaining === 1 || count <= 1) this.ticks.delete(code)
      else this.ticks.set(code, count - 1)
    }
  }
  clear() {
    this.started.clear()
    this.ticks.clear()
  }
}
