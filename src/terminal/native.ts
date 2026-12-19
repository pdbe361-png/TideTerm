import type { IMarker, Terminal } from '@xterm/xterm'

// Only arm on an observed empty prompt. A line of arbitrary output ending in "$"
// is not a boundary. xterm has already interpreted the ANSI colour sequences.
const login = String.raw`[\p{L}\p{N}_.-]+@[\p{L}\p{N}_.-]+`
const pattern = new RegExp(
  String.raw`^(?:\([\w.-]+\) )?(?:\[(?:${login}|[\w.-]+) [^\]\r\n]+\]|${login}(?:(?::[~\/][^#$%]*)|(?: [^#$% ]+ ))?|(?:ba|z|a|da)?sh(?:-\d+(?:\.\d+)*)?|[~\/][^\s#$%]* ?|[\w.-]+:[~\/][^#$%]*|)[#$%] $`,
  'u',
)
// The buffer has already consumed colour escapes. Match specific theme shapes,
// never an arbitrary line ending in a prompt-like glyph.
const zshArrow =
  /^(?:\([\p{L}\p{N}_.-]+\) +)?➜ {1,4}[\p{L}\p{N}_.~@+/-]+(?: +git:\([^()\s]{1,96}\)(?: +[✗✘✔*])?)? {1,3}$/u
const zshGit = new RegExp(
  String.raw`^(?:\([\w.-]+\) )?(?:${login}[: ]+)?[~/][^\s#$%]* (?:git:\([^()\s]+\)|\([^()\s]+\))(?: [✗✘✔*])? [❯%$#] $`,
  'u',
)
const zshBottom = /^(?:╰[─━]{1,6} ?)?[❯➜▶➤] {1,3}$/u
const zshTop =
  /^(?:╭[─━]{1,6} *)?(?:[\w.-]+@[\w.-]+[: ]+)?[~/][^\r\n]*$|^╭[─━]{1,6}.*(?:[\w.-]+@[\w.-]+|[~/]||)/u
export function isPrompt(s: string, previous = '') {
  if (s.length > 256 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s)) return false
  const candidate = s.length > 2 && !s.endsWith(' ') ? s + ' ' : s
  if (pattern.test(candidate) || zshArrow.test(s) || zshGit.test(s)) return true
  return zshBottom.test(s) && previous.length <= 256 && zshTop.test(previous)
}

export function promptPath(prefix: string) {
  const clean = prefix.replace(/^\([\w.-]+\) +/, '')
  if (zshGit.test(clean))
    return clean.match(/^(?:[\p{L}\p{N}_.-]+@[\p{L}\p{N}_.-]+[: ]+)?([~/][^\s#$%]*) /u)?.[1]
  // A short basename in [root@host web] is not an absolute directory.
  return (
    clean.match(/^[\w.-]+@[\w.-]+:([~/][^#$%]*)[#$%] ?$/)?.[1] ??
    clean.match(/^\[[^\]]+ ([~/][^\]]*)\][#$%] ?$/)?.[1] ??
    clean.match(/^(?:➜ +)?([~/]\S*) (?:git:\([^\s]+\)(?: [✗✘✔*])? )?(?:[%#$❯] )?$/u)?.[1]
  )
}

type Anchor = { mark: IMarker; prefix: string; col: number }
// xterm records autowrap on the continuation row. A hard newline is a
// boundary. Do not infer anything from the number of code units on screen.
function softText(term: Terminal, anchor: Anchor, end: number, submitted: boolean) {
  const b = term.buffer.active
  const first = anchor.mark.line
  if (b.type !== 'normal' || anchor.mark.isDisposed || first < 0 || end < first || end - first > 16)
    return
  let text = ''
  for (let i = first; i <= end; i++) {
    const row = b.getLine(i)
    if (!row || !!row.isWrapped !== i > first) return
    const from = i === first ? anchor.col : 0
    if (i === first && row.translateToString(false, 0, from) !== anchor.prefix) return
    if (i === end) {
      if (
        !submitted &&
        (b.cursorX < from || row.translateToString(true, b.cursorX) || b.getLine(i + 1)?.isWrapped)
      )
        return
      text += row.translateToString(submitted, from, submitted ? undefined : b.cursorX)
    } else {
      const next = b.getLine(i + 1)
      if (!next?.isWrapped) return
      // A wide glyph can leave a null cell at the right margin.
      const pad = row.getCell(term.cols - 1)?.getChars() === '' && next.getCell(0)?.getWidth() === 2
      text += row.translateToString(false, from, term.cols - (pad ? 1 : 0))
    }
    if (text.length > 2048) return
  }
  return text
}
export function nativeInput(term: Terminal, record: (text: string) => void) {
  let active: Anchor | undefined, pending: Anchor | undefined
  let typing = false
  function sent() {
    typing = true
  }
  function submit() {
    if (read() === undefined) return clear()
    pending?.mark.dispose()
    pending = active
    active = undefined
  }
  function finish(y: number) {
    if (!pending) return
    const { mark } = pending
    const b = term.buffer.active
    if (!mark.isDisposed && mark.line < y) {
      let end = mark.line
      while (end + 1 < y && end - mark.line <= 16 && b.getLine(end + 1)?.isWrapped) end++
      const text = softText(term, pending, end, true)
      if (text && !text.endsWith('^C')) record(text)
    }
    pending = undefined
    mark.dispose()
  }
  function clear() {
    pending?.mark.dispose()
    pending = undefined
    active?.mark.dispose()
    active = undefined
  }
  function read() {
    const b = term.buffer.active
    if (active) return softText(term, active, b.baseY + b.cursorY, false)
  }
  function observe() {
    const b = term.buffer.active,
      y = b.baseY + b.cursorY
    if (active) {
      const visible = read()
      // The final separator of a coloured prompt can arrive in another SSH
      // packet. Never consume a leading space that the user actually typed.
      if (!typing && visible === ' ' && !active.prefix.endsWith(' ')) {
        active.prefix += ' '
        active.col++
      }
      if (!typing && visible && active.prefix.includes('➜')) {
        // A Git segment may be painted after the directory.
        const longer = active.prefix + visible
        if (isPrompt(longer)) {
          active.prefix = longer
          active.col = b.cursorX
        }
      }
      if (visible !== undefined) return true
    }
    active?.mark.dispose()
    active = undefined
    if (pending && !pending.mark.isDisposed && y <= pending.mark.line) return false
    const row = b.getLine(y)
    if (
      !row ||
      row.isWrapped ||
      b.type !== 'normal' ||
      b.cursorX < 2 ||
      b.cursorX > 512 ||
      row.translateToString(true, b.cursorX)
    )
      return false
    const prefix = row.translateToString(false, 0, b.cursorX)
    const previous = b.getLine(y - 1)?.translateToString(true) ?? ''
    if (!isPrompt(prefix, previous)) return false
    finish(y)
    const mark = term.registerMarker(0)
    typing = false
    if (mark) active = { mark, prefix, col: b.cursorX }
    return !!active
  }
  function markedPrompt() {
    const b = term.buffer.active
    if (b.type === 'normal') finish(b.baseY + b.cursorY)
  }
  return {
    read,
    inputAnchor: () =>
      active && !active.mark.isDisposed && read() !== undefined
        ? { row: active.mark.line, column: active.col }
        : undefined,
    observe,
    clear,
    submit,
    markedPrompt,
    sent,
    directory: () => active && promptPath(active.prefix),
  }
}
