// Stored preferences outlive the fleet they were saved with. Keep one best-time
// slot per aircraft and fill missing, invalid or non-positive entries with zero.
export function bestTimes(stored: unknown, count: number): number[] {
  const list = Array.isArray(stored) ? stored : []
  return Array.from({ length: count }, (_, i) => {
    const value = Number(list[i])
    return Number.isFinite(value) && value > 0 ? value : 0
  })
}
