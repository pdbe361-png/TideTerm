import type { Terminal, ILink, IBufferLine } from '@xterm/xterm'
export type TargetLink = { kind: 'url' | 'ip' | 'path'; value: string }
export function recognize(value: string): TargetLink | undefined {
  if (
    !value ||
    value.length > 4096 ||
    /[\s\x00-\x1f\x7f\\<>"'\x60\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    return
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (!url.host || url.username || url.password) return
      return { kind: 'url', value: url.href }
    } catch {
      return
    }
  }
  if (
    /^\/(?!\/)/.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '.') &&
    !/[?*|;$]/.test(value)
  )
    return { kind: 'path', value: value.replace(/(.+)\/$/, '$1') }
  if (
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) &&
    value.split('.').every((v) => Number(v) <= 255 && String(Number(v)) === v)
  )
    return { kind: 'ip', value }
}
function cell(line: IBufferLine, index: number) {
  let n = 0
  for (let x = 0; x < line.length; x++) {
    const item = line.getCell(x)
    if (!item?.getWidth()) continue
    if (n >= index) return x
    n += (item.getChars() || ' ').length
  }
  return line.length
}
export function provideLinks(term: Terminal, remote: boolean, action: (link: TargetLink) => void) {
  return term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)
      const out: ILink[] = []
      if (line && term.buffer.active.type === 'normal') {
        const text = line.translateToString(true)
        const matches = text.matchAll(
          /(?:^|[\s=（('"，：])((?:https?:\/\/|\/)[^\s<>"'\x60，。；（）]+|\/|(?:\d{1,3}\.){3}\d{1,3}(?=$|[\s:,;)\]，。；]))/gi,
        )
        for (const m of matches) {
          const value = m[1].replace(/[.,;:)\]]+$/, '')
          const link = recognize(value)
          if (!link || (link.kind === 'path' && !remote)) continue
          const start = m.index! + m[0].length - m[1].length
          if (start + value.length === text.length && term.buffer.active.getLine(y)?.isWrapped)
            continue
          out.push({
            text: value,
            range: {
              start: { x: cell(line, start) + 1, y },
              end: { x: cell(line, start + value.length), y },
            },
            activate(e) {
              if (e.ctrlKey && e.button === 0 && line.translateToString(true) === text) action(link)
            },
          })
        }
      }
      callback(out)
    },
  })
}
