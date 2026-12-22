import { profileBlocked, type Profile } from '../ipc'

export const maxHops = 8

// A session references the preceding saved SSH host.
export function resolveHops(target: Profile, profiles: Profile[]): Profile[] | undefined {
  const visited = new Set([target.id])
  const hops: Profile[] = []
  let next = target.jumpId
  while (next) {
    if (visited.has(next) || hops.length === maxHops) return
    const p = profiles.find((item) => item.id === next)
    if (
      !p ||
      profileBlocked(p) ||
      !p.host ||
      !p.port ||
      !p.user ||
      (p.auth === 'key' && !p.keyPath)
    )
      return
    visited.add(next)
    hops.push(p)
    next = p.jumpId
  }
  return hops.reverse()
}
