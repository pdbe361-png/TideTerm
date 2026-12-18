import { describe, expect, it } from 'vitest'
import { riskyCommand } from '../src/terminal/risk'

describe('T167 production command confirmation patterns', () => {
  it('recognizes common destructive and disruptive operations', () => {
    for (const line of ['sudo rm -rf /srv/app', 'dd if=/dev/zero of=/dev/sda', 'systemctl restart app', 'docker system prune', 'kubectl delete pod test', 'DROP TABLE fixture', 'git reset --hard HEAD~1', 'cp x y; reboot']) {
      expect(riskyCommand(line), line).toBe(true)
    }
  })
  it('leaves routine inspection and navigation commands available', () => {
    for (const line of ['ls -la', 'pwd', 'cd /opt', 'systemctl status app', 'docker ps', 'kubectl get pods', 'git status', 'cat /proc/meminfo']) {
      expect(riskyCommand(line), line).toBe(false)
    }
  })
})
