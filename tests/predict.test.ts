import { it, expect, vi } from 'vitest'
import { createEchoPreview } from '../src/terminal/echoPreview'
it('T139 reconciles partial and unexpected output without duplicating characters', () => {
  const p = createEchoPreview()
  for (const c of 'docker lo') p.key('', c, 80)
  expect(p.suffix.value).toBe('docker lo')
  p.reconcile('doc')
  expect(p.suffix.value).toBe('ker lo')
  p.reconcile('docker lo')
  expect(p.suffix.value).toBe('')
  p.key('docker lo', 'g', 32)
  p.reconcile('docker login')
  expect(p.suffix.value).toBe('')
  p.key('d', 'o', 70)
  p.reconcile('dX')
  expect(p.suffix.value).toBe('')
})
it('T139 ignores arbitrary arguments, masked prompts, paste, controls and wrapping; expires silently', () => {
  vi.useFakeTimers()
  try {
    const p = createEchoPreview()
    for (const shown of [
      undefined,
      'Password: ',
      'echo --token ',
      'cat /tmp/',
      'git status && ',
      ' docker ',
    ]) {
      p.key(shown, 's', 88)
      expect(p.suffix.value).toBe('')
    }
    for (const input of ['中文', 'ls', '\r', '\t', '\x04', '\x1b[A']) {
      p.key('', input, 40)
      expect(p.suffix.value).toBe('')
    }
    p.key('', 's', 1)
    expect(p.suffix.value).toBe('')
    p.key('', 's', 10)
    expect(p.suffix.value).toBe('s')
    vi.advanceTimersByTime(2501)
    expect(p.suffix.value).toBe('')
  } finally {
    vi.useRealTimers()
  }
})
it('T141 previews built-in paths, options and a bounded first name without echoing arbitrary text', () => {
  const p = createEchoPreview()
  for (const input of [
    'docker exec -it web01',
    'systemctl restart nginx.service',
    'cd /var/log/',
    'git pull --ff-only',
    'tail -n 507',
    'docker compose logs --tail 51',
  ]) {
    for (const c of input) p.key('', c, 100)
    expect(p.suffix.value).toBe(input)
    p.reconcile(input.slice(0, 5))
    expect(p.suffix.value).toBe(input.slice(5))
    p.reconcile('wrong')
    expect(p.suffix.value).toBe('')
  }
  for (const line of [
    'docker login ',
    'docker exec -it web01 ',
    'docker logs --auth ',
    'git pull && ',
    'echo ',
    'docker inspect secret',
    'cd /home/private/',
    'journalctl -u ' + 'a'.repeat(31),
  ]) {
    p.key(line, 'x', 100)
    expect(p.suffix.value).toBe('')
  }
})
