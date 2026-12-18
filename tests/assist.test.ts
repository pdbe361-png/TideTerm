import { expect, it } from 'vitest'
import { catalog, optionsFor, suggest } from '../src/terminal/catalog'
it('T51 常用命令、用途、参数和去重', () => {
  expect(catalog.length).toBeGreaterThan(45)
  expect(suggest('磁盘空间')[0].text).toBe('df -h')
  expect(suggest('pw')[0].text).toBe('pwd')
  expect(
    suggest('ls')
      .slice(0, 2)
      .map((a) => a.text),
  ).toEqual(['ls -la', 'ls -lh'])
  expect(optionsFor('docker logs --t').map((a) => a.text)).toContain('docker logs --tail 200 ')
  expect(suggest('docker logs ').filter((a) => a.text === 'docker logs -f ')).toHaveLength(1)
})
it('T54 分词、缩写、同前缀排序和按服务器用途推荐', () => {
  const history = { source: '历史', text: 'docker logs app', count: 8, last: Date.now(), help: '' }
  expect(suggest('dklg', [history])[0].text).toBe(history.text)
  expect(suggest('docker app', [history])[0].text).toBe(history.text)
  expect(suggest('do', [history, { ...history, text: 'docker info', star: true }])[0].text).toBe(
    'docker info',
  )
  expect(suggest('', [], '容器集群')[0].text.startsWith('docker')).toBe(true)
  expect(suggest('', [], 'Python 服务')[0].text.startsWith('python')).toBe(true)
  expect(
    suggest('docker', [history, { ...history, count: 2, text: 'docker version' }])[0].text,
  ).toBe(history.text)
})
import { permitted } from '../src/terminal/privacy'
it('T59 过滤敏感输入、控制符和隐私前缀', () => {
  for (const value of [
    ' pwd',
    'x\ry',
    'a\nb',
    '\x1b[A',
    'X=5 echo',
    'curl --header something',
    'sshpass -p example',
    'echo PRIVATE KEY',
    'echo --token=example',
    'https://u:p@example.invalid',
    'mysql -pabc',
    'a'.repeat(48),
  ])
    expect(permitted(value)).toBe(false)
  expect(permitted('ls -la /tmp')).toBe(true)
})
it('T60 500 条历史检索耗时与候选数量', () => {
  const list = Array.from({ length: 500 }, (_, i) => ({
    text: 'docker logs ' + i,
    source: '历史',
    count: i,
    help: '容器',
  }))
  const times: number[] = []
  for (let i = 0; i < 100; i++) {
    const t = performance.now()
    const rows = suggest('docker lo', list, 'docker')
    times.push(performance.now() - t)
    expect(rows.length).toBe(7)
  }
  const p95 = times.sort((a, b) => a - b)[94]
  console.log('500-entry search, p95 (ms)', p95.toFixed(2))
  expect(p95).toBeLessThan(100)
})
import { recognize } from '../src/terminal/links'
it('T63 网址只允许 http/https，拒绝带用户信息和其他协议', () => {
  expect(recognize('https://example.test')?.kind).toBe('url')
  for (const v of [
    'javascript:test',
    'file:///test',
    'https://name@example.org/test',
    'http://example.test/\n',
  ])
    expect(recognize(v)).toBeUndefined()
})
it('T64 只接受绝对路径，拒绝父目录和命令片段', () => {
  for (const v of ['/资料', '/tmp/report.txt', '/', '/var/log/'])
    expect(recognize(v)?.kind).toBe('path')
  for (const v of ['../', '/tmp/../key', '/tmp/a;ls', '//server/share'])
    expect(recognize(v)).toBeUndefined()
})
it('T65 IPv4 检查地址范围和边界', () => {
  expect(recognize('127.0.0.1')?.kind).toBe('ip')
  for (const v of ['127.0.1', '300.2.3.4', 'a1.2.3.4', '011.2.3.4'])
    expect(recognize(v)).toBeUndefined()
})
