import { ref } from 'vue'
import { catalog } from './catalog'
import { permitted } from './privacy'

// Fixed command prefixes and narrowly scoped operands only. Never consult history.
const known = new Set<string>()
for (const command of [
  ...catalog.map((x) => x.text),
  'cd ',
  'ls ',
  'pwd',
  'mkdir ',
  'vim ',
  'cat ',
  'docker ',
  'sudo ',
  'systemctl ',
  'journalctl ',
  'git ',
  'tail ',
  'python3 ',
  'echo ',
  'ssh ',
  'curl ',
  'npm ',
  'node ',
  'grep ',
  'kubectl ',
  'clear',
  'exit',
  'docker logs --follow ',
  'docker logs --tail ',
  'docker compose logs --tail ',
  'docker compose up -d',
  'systemctl restart ',
  'systemctl stop ',
  'systemctl start ',
  'systemctl reload ',
  'systemctl status --no-pager ',
  'git fetch --all',
  'git pull --ff-only',
  'git branch -a',
  'kubectl get pods -A',
  'kubectl get pods -o wide',
  'date -u',
  'ls -alh ',
  'ls -lah ',
  'cd ../',
  'cd ./',
]) {
  const safe = command.match(/^[a-zA-Z][a-zA-Z0-9 ._~+\/=-]*/)?.[0]
  if (!safe) continue
  for (let n = 1; n <= Math.min(80, safe.length); n++) known.add(safe.slice(0, n))
}
// Only the first service/container name, or a bounded numeric count.
function safePrefix(s: string) {
  return (
    known.has(s) ||
    /^(?:docker (?:exec -it|inspect|logs(?: -f| --follow)?)|systemctl (?:status|restart|reload|start|stop|is-active)|journalctl -u|kubectl (?:describe pod|logs -f)) [a-zA-Z0-9][a-zA-Z0-9_.-]{0,30} ?$/.test(
      s,
    ) ||
    /^(?:(?:docker(?: compose)? logs --tail|(?:head|tail|journalctl) -n) \d{1,6} ?)$/.test(s)
  )
}
export function createEchoPreview() {
  const suffix = ref('')
  let expected = '',
    confirmed = 0
  let timeout: ReturnType<typeof setTimeout> | undefined
  function clear() {
    clearTimeout(timeout)
    expected = ''
    confirmed = 0
    suffix.value = ''
  }
  function key(shown: string | undefined, data: string, space: number) {
    if (
      shown === undefined ||
      !/^[a-zA-Z0-9 ._~+\/=-]$/.test(data) ||
      (expected && (!expected.startsWith(shown) || shown.length < confirmed))
    )
      return clear()
    const full = (expected || shown) + data
    if (!safePrefix(full) || !permitted(full) || full.length - shown.length >= space) return clear()
    expected = full
    confirmed = shown.length
    suffix.value = full.slice(confirmed)
    clearTimeout(timeout)
    timeout = setTimeout(clear, 2500)
  }
  function reconcile(shown: string | undefined) {
    if (!expected) return
    if (
      shown === undefined ||
      shown.length < confirmed ||
      !expected.startsWith(shown) ||
      shown === expected
    )
      return clear()
    confirmed = shown.length
    suffix.value = expected.slice(confirmed)
  }
  return { key, reconcile, clear, suffix }
}
