import { expect, it } from 'vitest'
import { suggest, optionsFor } from '../src/terminal/catalog'
import { commandLine } from '../src/terminal/commandLine'
it('T76 retains sudo, quoted pipes and spacing, chooses only relevant flags', () => {
  expect(suggest('sudo -u app docker  lo')[0]?.text).toBe('sudo -u app docker  logs -f ')
  expect(suggest("echo 'a|b' | gre")[0].text).toBe("echo 'a|b' | grep -n ")
  expect(suggest('git status && docker compose lo')[0].text).toBe(
    'git status && docker compose logs -f',
  )
  expect(optionsFor('docker logs --follow --t').some((e) => e.text.endsWith('--tail 200 '))).toBe(
    true,
  )
  expect(optionsFor('docker logs --follow --f')).toHaveLength(0)
  expect(optionsFor('docker ps --t')).toHaveLength(0)
  expect(commandLine("echo 'a|")).toBeUndefined()
  expect(commandLine('ls # comment')).toBeUndefined()
  expect(commandLine('echo $(date')).toBeUndefined()
})
import { historyOptions } from '../src/terminal/learned'
it('T80 only safe history options and common arguments from the same command', () => {
  const records = [
    'docker logs -f billing',
    'docker logs --timestamps billing',
    'docker logs --tail 20 batch',
    'docker logs --token fake',
    'docker logs demo | cat',
    'docker inspect db',
    'journalctl -u payments',
    'echo private',
    'docker logs "two words"',
  ].map((text) => ({ text, source: '历史', help: '' }))
  const options = historyOptions('sudo docker logs --follow b', records)
  expect(options.map((v) => v.text)).toEqual([
    'sudo docker logs --follow billing',
    'sudo docker logs --follow batch',
  ])
  expect(options[0].count).toBe(2)
  expect(historyOptions('docker logs --ti', records)[0]?.text).toBe('docker logs --timestamps ')
  expect(historyOptions('docker logs --tail ', records)).toHaveLength(0)
  expect(
    historyOptions('docker logs ', records)
      .filter((e) => !e.text.includes(' -'))
      .map((e) => e.text),
  ).toEqual(['docker logs billing', 'docker logs batch'])
  expect(historyOptions('journalctl -u p', records)[0]?.text).toBe('journalctl -u payments')
  expect(historyOptions('echo p', records)).toHaveLength(0)
  expect(historyOptions('docker logs -f -f', records)).toHaveLength(0)
})
import { catalog } from '../src/terminal/catalog'
it('T83 Chinese catalog and nested CLI usage', () => {
  expect(new Set(catalog.map((v) => v.text)).size).toBe(catalog.length)
  expect(catalog.length).toBeGreaterThanOrEqual(150)
  expect(catalog.every((v) => /[\u4e00-\u9fff]/.test(v.help))).toBe(true)
  expect(suggest('docker lo')[0].text).toBe('docker logs -f ')
  expect(suggest('docker compose logs --ta')[0].text).toBe('docker compose logs --tail 100 ')
  expect(suggest('kubectl get pods -o')[0].text).toBe('kubectl get pods -o wide')
  expect(suggest('git diff --ca')[0].text).toBe('git diff --cached')
  expect(suggest('服务运行状态')[0].text).toBe('systemctl status ')
  console.log('Chinese catalog entries', catalog.length)
})
it('T76 suggests option values instead of unrelated flags', () => {
  expect(optionsFor('docker logs --tail 2').map((v) => v.text)).toEqual(['docker logs --tail 200 '])
  expect(optionsFor('kubectl get pods -o j')[0].text).toBe('kubectl get pods -o json')
  expect(optionsFor('journalctl -u ')).toHaveLength(0)
  expect(optionsFor('find . -type d')[0].text).toBe('find . -type d ')
})
import { parameterHelp } from '../src/terminal/catalog'
it('T148 describes partial flags, explicit values and positional operands', () => {
  expect(parameterHelp('docker logs --ta')).toEqual({
    label: '--tail <行数>',
    detail: '限制输出末尾的行数',
  })
  expect(parameterHelp('docker logs --tail 513')?.label).toBe('--tail <行数>')
  expect(parameterHelp('docker logs --tail 513 ')?.label).toBe('<容器>')
  expect(parameterHelp('sudo kubectl logs -n ')?.label).toBe('-n <命名空间>')
  expect(parameterHelp('docker exec -it ')?.label).toBe('<容器>')
  expect(parameterHelp('docker exec -it web01 ')?.label).toBe('<命令>')
  for (const command of [
    'docker logs --zz',
    'docker logs --token abc',
    'docker login ',
    "cat 'unclosed",
    'docker logs -- ',
  ])
    expect(parameterHelp(command)).toBeUndefined()
})

it('T246 chmod offers modes and flags at the correct operand, including sudo', () => {
  expect(suggest('chmo').some((row) => row.text === 'chmod ')).toBe(true)
  expect(optionsFor('chmod ').map((row) => row.text)).toContain('chmod 755 ')
  expect(optionsFor('sudo chmod -R 6').map((row) => row.text)).toEqual([
    'sudo chmod -R 644 ',
    'sudo chmod -R 600 ',
    'sudo chmod -R 640 ',
    'sudo chmod -R 664 ',
  ])
  expect(optionsFor('chmod -R --r')).toHaveLength(0)
  expect(optionsFor('chmod 644 ')).toHaveLength(0)
  expect(parameterHelp('chmod -R ')?.label).toBe('<权限>')
  expect(parameterHelp('chmod -c 644 ')?.label).toBe('<文件或目录>')
})

it('T252 adds context-specific ownership, archive, sync, log and multiplexer hints', () => {
  expect(optionsFor('sudo chown -R').map((row) => row.text)).toEqual(['sudo chown -R '])
  expect(parameterHelp('chown -R ')?.label).toBe('<用户[:组]>')
  expect(parameterHelp('chown --from ')?.label).toBe('--from <原用户或组>')
  expect(parameterHelp('chown --from old:group new:group ')?.label).toBe('<文件或目录>')
  expect(parameterHelp('chgrp --reference ')?.label).toBe('--reference <参考文件>')
  expect(parameterHelp('chgrp --reference sample ')?.label).toBe('<文件或目录>')
  expect(optionsFor('chown root ')).toEqual([])
  expect(optionsFor('rsync --ex').map((row) => row.text)).toContain('rsync --exclude ')
  expect(optionsFor('rsync --exclude ')).toEqual([])
  expect(parameterHelp('rsync --exclude pattern ')?.label).toBe('<源路径>')
  expect(parameterHelp('rsync -n source/')?.label).toBe('<源路径>')
  expect(parameterHelp('rsync -av source/ ')?.label).toBe('<目标路径>')
  expect(parameterHelp('tar -czf ')?.label).toBe('-czf <归档文件>')
  expect(optionsFor('tar -czf -')).toEqual([])
  expect(parameterHelp('tar -czf archive.tar.gz ')?.label).toBe('<文件或目录>')
  expect(optionsFor('journalctl -p w').map((row) => row.text)).toEqual(['journalctl -p warning '])
  expect(optionsFor('journalctl --output json').map((row) => row.text)).toEqual([
    'journalctl --output json ',
    'journalctl --output json-pretty ',
  ])
  expect(optionsFor('journalctl --unit ')).toEqual([])
  expect(parameterHelp('tmux attach -t ')?.label).toBe('-t <会话>')
  expect(parameterHelp('tmux new-session -c ')?.label).toBe('-c <目录>')
  expect(parameterHelp('screen -r ')?.label).toBe('-r <会话>')
})
