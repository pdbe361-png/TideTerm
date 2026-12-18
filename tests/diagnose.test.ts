import { describe, expect, it } from 'vitest'
import { diagnose } from '../src/ops/diagnose'
describe('offline diagnosis', () => {
  it.each([
    ['write /tmp: no space left on device', '磁盘空间或配额'],
    ['ssh: could not resolve hostname build', '域名解析异常'],
    ['访问远端时发生连接超时', '连接超时'],
    ['TCP connection refused', '连接被拒绝'],
    ['publickey permission denied', '权限或身份验证'],
    ['容器内存不足', '内存压力'],
    ['open /tmp/a: no such file or directory', '路径或文件缺失'],
  ])('%s', (text, topic) => expect(diagnose(text)[0]?.title).toBe(topic))
  it('abstains if evidence is insufficient', () => {
    for (const line of [
      'regular output',
      'all jobs done',
      'ssh connection opened',
      '安装完成',
      '   ',
      'no',
      'memory level normal',
    ])
      expect(diagnose(line)).toEqual([])
  })
  it('deduplicates and ranks at most three suggestions', () => {
    const text =
      'connection refused\nconnection refused\nout of memory\nno space left on device\npermission denied'
    expect(new Set(diagnose(text).map((x) => x.title)).size).toBe(3)
  })
})
