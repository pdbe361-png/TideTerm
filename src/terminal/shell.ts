import { invoke } from '@tauri-apps/api/core'
import type { Terminal, IMarker, IDisposable } from '@xterm/xterm'
import { ref, computed, shallowRef, watch, onBeforeUnmount } from 'vue'
import { useSessions, type Tab } from '../sessions/store'
import type { Preferences } from './preferences'
import { suggest, parameterHelp, type Entry, type ParameterHelp } from './catalog'
import {
  hintSource,
  usage,
  track,
  relatedProfiles,
  journal,
  journals,
  retainJournals,
} from './journal'
import { createEchoPreview } from './echoPreview'
import { placeHints } from './hintPlacement'
import { frameTask } from '../stability/frameTask'
import { createRemoteHints } from './remoteHints'
import { nativeInput } from './native'
import { permitted } from './privacy'
import { riskyCommand } from './risk'
import { isReadOnly } from '../ipc'

// PS0 is expanded after a complete command, before execution. Preserve existing prompt hooks.
export const bashSetup =
  String.raw` if [[ -n "@{BASH_VERSION-}" && -z "@{__tt_active-}" ]] && (( BASH_VERSINFO[0] * 10 + BASH_VERSINFO[1] >= 44 )); then __tt_active=1; __tt_prompt(){ local rc=$?; if [[ ! "$PWD" =~ [[:cntrl:]] ]]; then printf '\033]7;file://%s\007' "@{PWD//%/%25}"; fi; printf '\033]133;D;%s\007\033]133;A\007' "$rc"; return "$rc"; }; if (( BASH_VERSINFO[0] * 10 + BASH_VERSINFO[1] >= 51 )); then PROMPT_COMMAND=(__tt_prompt "@{PROMPT_COMMAND[@]}"); else PROMPT_COMMAND="__tt_prompt; @{PROMPT_COMMAND-}"; fi; PS1="$PS1"'\[\e]133;B\a\]'; PS0=$'\e]133;C\a'"@{PS0-}"; fi`.replaceAll(
    '@{',
    '${',
  )

// ConPTY can emit control sequences before painting a batch. The local prompt
// provides a second, visible boundary. Never infer a command from a prompt alone.
const localPrompt = 'TideTerm> '
export const localSetup = bashSetup.replace('PS1="$PS1"', 'PS1="' + localPrompt + '"')
export type Block = {
  command: string
  body: string
  duration: number
  status: string
  truncated: boolean
  id: number
}
type Options = { tab: Tab; active: boolean; visible: boolean; preferences: Preferences }
export function useShell(
  term: Terminal,
  opts: Options,
  notify: (message: string) => void,
  fill: (text: string) => void,
  risk: (text: string) => void,
) {
  const blocks = shallowRef<Block[]>([]),
    running = ref(''),
    ghost = ref(''),
    list = shallowRef<Entry[]>([]),
    argumentHelp = shallowRef<ParameterHelp>(),
    index = ref(0),
    expanded = ref(false),
    explicitList = ref(false),
    compactList = ref(false)
  const tabAccept = computed(
    () => expanded.value && (opts.preferences.hintTab === 'candidate' || explicitList.value),
  )
  const ghostStyle = ref({}),
    listStyle = ref({})
  let prompt = false,
    start: IMarker | undefined,
    col = 0,
    hidden: string | undefined,
    original = '',
    waiting = false
  let execution: { command: string; mark: IMarker; time: number; col: number } | undefined,
    sequence = 0
  const native = nativeInput(term, remember)
  function remember(command: string) {
    if (!permitted(command)) return
    if (opts.preferences.autoComplete && opts.preferences.hintHistory)
      tab.recentCommands = [
        command,
        ...(tab.recentCommands ?? []).filter((s) => s !== command),
      ].slice(0, 100)
    track(tab, command, notify)
  }
  const tab = opts.tab,
    events: IDisposable[] = []
  const sessions = useSessions()
  const remote = createRemoteHints(tab)
  const preview = createEchoPreview()
  const scrollWork = frameTask(() => refresh())
  let scrolledAway = false
  let layoutSignature = ''
  const predicting = () => tab.predictInput && (!tab.predictAuto || tab.predicting)
  let keyboard = false
  const stopPreview = () => {
    keyboard = false
    preview.clear()
  }
  const clearFocus = () => {
    scrollWork.clear()
    stopPreview()
    hide()
  }
  watch(() => [predicting(), opts.visible, opts.active], stopPreview, { flush: 'sync' })
  const sources = computed(() =>
    opts.active &&
    opts.visible &&
    tab.phase === 'online' &&
    opts.preferences.autoComplete &&
    opts.preferences.hintHistory
      ? relatedProfiles(tab.target, sessions.profiles, opts.preferences.hintScope)
      : [],
  )
  const candidates = hintSource(
    tab,
    () => sources.value,
    () => opts.preferences,
  )
  let current:
    | { owned: Entry[]; prefs: Preferences; context: string; folder?: string; explicit: boolean }
    | undefined
  watch(
    sources,
    async (rows, _, onCleanup) => {
      let stopped = false
      const release = retainJournals(rows.map(({ key }) => key))
      onCleanup(() => {
        stopped = true
        release()
      })
      for (const { key } of rows) {
        if (stopped) return
        if (!journals[key]) await journal(key).catch(() => {})
      }
      if (!stopped && rows.length) refresh()
    },
    { immediate: true, flush: 'post' },
  )
  const normal = () =>
    tab.phase === 'online' && term.buffer.active.type === 'normal' && tab.target.type !== 'echo'
  // SSH can acknowledge "l" while the next "s" is still in flight. Keep only
  // the expected length for hints and reconcile optional previews separately.
  let reportedDirectory: string | undefined
  let echoLength = 0
  let lastInputAt: number | undefined
  function sent(data: string) {
    const physical = keyboard
    keyboard = false
    if (!physical) preview.clear()
    if (/[\r\n]/.test(data)) reportedDirectory = undefined
    if (!normal() || (!start && !tab.nativeReady)) return
    lastInputAt = performance.now()
    if (tab.nativeReady) native.sent()
    const shown = readLine()
    if (
      physical &&
      predicting() &&
      tab.target.type === 'ssh' &&
      canShow() &&
      (!echoLength || preview.suffix.value) &&
      !term.hasSelection()
    ) {
      preview.key(shown, data, term.cols - term.buffer.active.cursorX)
    } else preview.clear()
    if (shown === undefined || !/^[ -~]+$/.test(data)) {
      echoLength = 0
    } else {
      echoLength = Math.max(shown.length, echoLength) + data.length
    }
    hide()
    if (preview.suffix.value) position()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  function hide() {
    current = undefined
    layoutSignature = ''
    remote.cancel()
    clearTimeout(timer)
    if (list.value.length) list.value = []
    argumentHelp.value = undefined
    index.value = 0
    expanded.value = false
    explicitList.value = false
    ghost.value = ''
  }
  function forget() {
    scrollWork.clear()
    scrolledAway = false
    stopPreview()
    echoLength = 0
    lastInputAt = undefined
    native.clear()
    tab.nativeReady = false
    hide()
    start?.dispose()
    start = undefined
    prompt = false
    waiting = false
    original = ''
    hidden = undefined
  }
  function interrupt() {
    if (execution) tab.lastResult = '结果未知'
    execution?.mark.dispose()
    execution = undefined
    running.value = ''
  }
  function reset() {
    tab.predictInput = false
    tab.predictAuto = false
    tab.predicting = false
    reportedDirectory = undefined
    remote.reset()
    clearLocal()
    forget()
    interrupt()
    tab.shellReady = false
    tab.recentCommands = []
  }
  function readLine(submitted = false) {
    const b = term.buffer.active
    if (!start && !submitted && tab.nativeReady && normal()) return native.read()
    if (!start || start.isDisposed || !normal()) return
    let end = b.baseY + b.cursorY
    if (submitted && end > start.line && !b.getLine(end)?.isWrapped && b.cursorX === 0) end--
    if (end < start.line || end - start.line > 16) return
    let input = ''
    for (let row = start.line; row <= end; row++) {
      const line = b.getLine(row)
      if (!line || (row > start.line && !line.isWrapped)) return
      const from = row === start.line ? col : 0
      if (row === end && !submitted) {
        if (b.cursorX < from || line.translateToString(true, b.cursorX)) return
        input += line.translateToString(false, from, b.cursorX)
      } else input += line.translateToString(row === end, from)
    }
    return input
  }
  function complete(rawCode: string | undefined, beforePrompt = false) {
    if (!execution) return
    const { command, mark, time, col } = execution
    const status = rawCode && /^\d{1,3}$/.test(rawCode) ? '退出码 ' + rawCode : '结果未知'
    const b = term.buffer.active,
      end = b.baseY + b.cursorY - (beforePrompt ? 1 : 0)
    let body = '',
      truncated = mark.isDisposed
    const from = truncated ? 0 : mark.line
    for (let i = end; i >= from; i--) {
      const line = b.getLine(i)
      if (!line) break
      const chunk = line.translateToString(true, i === from && !mark.isDisposed ? col : 0)
      body = chunk + (i === end || b.getLine(i + 1)?.isWrapped ? '' : '\n') + body
      if (body.length > 60000 || end - i >= 1999) {
        body = body.slice(-60000)
        truncated = true
        break
      }
    }
    mark.dispose()
    execution = undefined
    running.value = ''
    const duration = Date.now() - time
    blocks.value = [
      { command, status, body: body.replace(/\n$/, ''), duration, truncated, id: ++sequence },
      ...blocks.value.slice(0, 49),
    ]
    tab.lastResult = status + ' · ' + duration + ' ms'
    if (opts.preferences.notifyDone || opts.preferences.systemNotify)
      notify(tab.name + ' · ' + tab.lastResult)
    if (opts.preferences.systemNotify) {
      const exitCode = rawCode && /^\d{1,3}$/.test(rawCode) ? Number(rawCode) : null
      const result = tab.lastResult
      void invoke<boolean>('command_notice', { exitCode })
        .catch(() => false)
        .then((ok) => {
          if (!ok && opts.preferences.systemNotify)
            notify(result + ' · 系统通知不可用，已在窗口内提醒')
        })
    }
  }
  let localStart = 0,
    awaitLocalPrompt = false,
    localStatus: string | undefined
  function clearLocal() {
    localStart = 0
    awaitLocalPrompt = false
    localStatus = undefined
  }
  function localMarker(kind: string, code: string | undefined) {
    if (kind === 'A') prompt = true
    if (kind === 'B' && prompt) {
      awaitLocalPrompt = true
      prompt = false
    }
    if (kind === 'C' && start) {
      localStart = Date.now()
      waiting = true
      hide()
      tab.lastResult = '运行中'
    }
    if (kind === 'D') localStatus = code
    return true
  }
  function localPaint() {
    if (!normal()) return
    const b = term.buffer.active,
      y = b.baseY + b.cursorY
    // Wait for the final echo before taking a single-line command. A redraw
    // may contain the last keystrokes, CR/LF, stdout and next prompt together.
    if (localStart && start && (start.isDisposed || y > start.line)) {
      if (!start.isDisposed) {
        const row = b.getLine(start.line)
        const command = row?.translateToString(true, col)
        if (
          row?.translateToString(false, 0, col) === localPrompt &&
          command &&
          permitted(command) &&
          !b.getLine(start.line + 1)?.isWrapped &&
          row.translateToString(true).length < term.cols
        ) {
          const mark = term.registerMarker(start.line + 1 - y)
          if (mark) {
            remember(command)
            execution = { command, mark, time: localStart, col: 0 }
            running.value = command
          }
        }
      }
      start.dispose()
      start = undefined
      localStart = 0
      if (!execution) tab.lastResult = undefined
    }
    if (
      !awaitLocalPrompt ||
      localStart ||
      b.cursorX < localPrompt.length ||
      b.getLine(y)?.translateToString(false, 0, localPrompt.length) !== localPrompt
    )
      return
    complete(localStatus, true)
    forget()
    clearLocal()
    start = term.registerMarker(0)
    col = localPrompt.length
    tab.shellReady = !!start
  }
  function marker(data: string) {
    if (!normal()) return false
    const [kind, code] = data.split(';')
    if (tab.target.type === 'local') return localMarker(kind, code)
    if (kind === 'A') {
      native.markedPrompt()
      forget()
      interrupt()
      prompt = true
    } else if (kind === 'B' && prompt) {
      prompt = false
      start = term.registerMarker(0)
      col = term.buffer.active.cursorX
      tab.shellReady = !!start
    } else if (kind === 'C' && start) {
      const command = readLine(true)
      forget()
      if (command && permitted(command)) {
        remember(command)
        const mark = term.registerMarker(0)
        if (mark) {
          execution = { command, mark, col: term.buffer.active.cursorX, time: Date.now() }
          tab.lastResult = '运行中'
          running.value = command
        }
      } else tab.lastResult = undefined
    } else if (kind === 'D') {
      forget()
      complete(code)
    }
    return true
  }
  function selection() {
    const pick = list.value[index.value]?.text
    ghost.value =
      opts.preferences.inlineHint && pick?.startsWith(original) ? pick.slice(original.length) : ''
  }
  function position(force = false) {
    selection()
    if (!list.value.length && !preview.suffix.value && !argumentHelp.value) return
    const b = term.buffer.active
    const desiredWidth =
      186 +
      Math.max(
        0,
        ...list.value.map((item) => item.text.length),
        argumentHelp.value?.label.length ?? 0,
      ) *
        7.6
    const signature = [
      b.cursorX,
      b.cursorY,
      term.cols,
      term.rows,
      term.options.fontSize,
      term.options.fontFamily,
      term.options.letterSpacing,
      desiredWidth,
      list.value.length,
      !!argumentHelp.value,
    ].join('|')
    if (!force && signature === layoutSignature) return
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen')
    if (!screen) return
    layoutSignature = signature
    const h = screen.offsetHeight / term.rows,
      w = screen.offsetWidth / term.cols
    const host = term.element!.parentElement!
    const x = host.offsetLeft + screen.offsetLeft + b.cursorX * w,
      y = host.offsetTop + screen.offsetTop + b.cursorY * h
    ghostStyle.value = {
      top: y + 'px',
      left: x + 1 + 'px',
      lineHeight: h + 'px',
      fontSize: term.options.fontSize + 'px',
      fontFamily: term.options.fontFamily,
      letterSpacing: (term.options.letterSpacing || 0) + 'px',
      maxWidth: (term.cols - b.cursorX) * w + 'px',
    }
    if (!list.value.length && !argumentHelp.value) return
    const placement = placeHints(
      {
        left: host.offsetLeft,
        top: host.offsetTop,
        width: host.clientWidth,
        height: host.clientHeight,
      },
      { x, y, height: h },
      desiredWidth,
      list.value.length + (argumentHelp.value ? 2 : 0),
    )
    compactList.value = placement.compact
    listStyle.value = {
      width: placement.width + 'px',
      left: placement.left + 'px',
      top: placement.top + 'px',
      transform: placement.above ? 'translateY(-100%)' : '',
      maxHeight: placement.maxHeight + 'px',
    }
  }
  function canShow(allowWaiting = false) {
    if (isReadOnly(tab.target)) return false
    return (
      (!!start || tab.nativeReady) &&
      (!waiting || allowWaiting) &&
      normal() &&
      opts.active &&
      opts.visible &&
      term.textarea === document.activeElement &&
      term.buffer.active.viewportY === term.buffer.active.baseY &&
      !document.querySelector('dialog[open]')
    )
  }
  function refresh(explicit = false, delayed = false) {
    scrollWork.clear()
    clearTimeout(timer)
    if (!opts.preferences.autoComplete) return hide()
    if (!canShow()) return hide()
    const q = readLine()
    if (echoLength && (q === undefined || q.length < echoLength)) return hide()
    echoLength = 0
    if (current?.explicit && original === q) explicit = true
    const { suggestList, inlineHint } = opts.preferences
    if (q !== hidden) hidden = undefined
    if (
      q === undefined ||
      (!explicit && (q.length < opts.preferences.hintMin || q === hidden)) ||
      (q && !permitted(q)) ||
      (!suggestList && !inlineHint)
    )
      return hide()
    const prefs = opts.preferences
    const folder = reportedDirectory ?? native.directory()
    if (
      current &&
      original === q &&
      current.explicit === explicit &&
      current.prefs === prefs &&
      current.context === usage(tab) &&
      current.folder === folder &&
      current.owned === candidates()
    ) {
      position()
      return
    }
    remote.cancel()
    // Count the configured debounce from the actual edit, including time
    // already spent waiting for SSH to return the characters.
    const elapsed = lastInputAt === undefined ? 0 : performance.now() - lastInputAt
    const remaining = prefs.hintDelay - elapsed
    if (!explicit && !delayed && remaining > 0) {
      hide()
      timer = setTimeout(() => refresh(false, true), remaining)
      return
    }
    original = q
    expanded.value = suggestList && (explicit || prefs.hintKeys)
    explicitList.value = explicit
    index.value = 0
    const owned = candidates(),
      context = usage(tab)
    current = { owned, prefs, context, folder, explicit }
    argumentHelp.value =
      prefs.suggestList && prefs.hintBuiltin && prefs.hintArgumentHelp
        ? parameterHelp(q)
        : undefined
    list.value = suggest(q, owned, context, prefs.hintLimit, {
      hintBuiltin: prefs.hintBuiltin,
      hintParams: prefs.hintParams,
      prefixOnly: !explicit,
    }).filter((v) => permitted(v.text))
    position()
    remote.complete(q, folder, prefs.hintLimit, (rows) => {
      if (!rows.length || echoLength || !canShow() || readLine() !== q || original !== q) return
      const seen = new Set(rows.map((r) => r.text))
      list.value = [...rows, ...list.value.filter((r) => !seen.has(r.text))].slice(
        0,
        prefs.hintLimit,
      )
      index.value = 0
      position()
    })
  }
  // Keep the differing part of long candidates visible, without altering the
  // text that is copied, read by accessibility tools or sent to the terminal.
  function displayParts(text: string) {
    if (original.length <= 12 || !text.startsWith(original)) return [text]
    const last = Array.from(original).slice(-12).join('')
    const cut = Math.max(
      original.length - last.length,
      original.lastIndexOf(' ', original.length - 6) + 1,
    )
    return cut ? [text.slice(0, cut), text.slice(cut)] : [text]
  }
  function accept(n: number, word = false) {
    if (echoLength || !canShow() || readLine() !== original) return hide()
    const listSource = list.value[n]?.source ?? ''
    const next = list.value[n]?.text
    if (!next || !permitted(next)) return hide()
    hide()
    if (!next.startsWith(original)) {
      fill(next)
      notify('非前缀匹配，已填入命令栏。请先核对终端中的原输入。')
      return
    }
    const tail = next.slice(original.length)
    waiting = true
    const path = ['目录', '文件'].includes(listSource)
    term.paste(word && !path ? (tail.match(/^\s*\S+\s*/)?.[0] ?? tail) : tail)
  }
  function key(e: KeyboardEvent) {
    if (
      e.type === 'keydown' &&
      e.key === 'Enter' &&
      !e.isComposing &&
      e.keyCode !== 229 &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.metaKey &&
      normal() &&
      opts.active &&
      tab.target.type === 'ssh' &&
      tab.target.profile.meta?.env === '生产' &&
      !tab.target.readOnly &&
      (!!start || tab.nativeReady)
    ) {
      const line = readLine()
      if (line === undefined || (echoLength && line.length < echoLength)) {
        e.preventDefault()
        e.stopPropagation()
        notify('请等待回显并将光标移至命令行末尾后再提交')
        return false
      }
      if (line && riskyCommand(line)) {
        e.preventDefault()
        e.stopPropagation()
        risk(line)
        return false
      }
    }
    if (
      e.type === 'keydown' &&
      (e.key.length !== 1 ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey)
    )
      stopPreview()
    if (
      e.type !== 'keydown' ||
      e.isComposing ||
      e.keyCode === 229 ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey ||
      !canShow(e.key === 'Enter' || e.ctrlKey)
    )
      return true
    if (tab.nativeReady && !e.ctrlKey && e.key === 'Enter') {
      echoLength = 0
      native.submit()
      tab.lastResult = undefined
      tab.nativeReady = false
      hide()
      return true
    }
    if (e.ctrlKey && e.code === 'Space' && opts.preferences.suggestList) {
      hidden = undefined
      refresh(true)
      if (!list.value.length) return true
    } else if (e.ctrlKey && ['KeyC', 'KeyD', 'KeyR'].includes(e.code)) {
      forget()
      return true
    } else if (!e.ctrlKey && e.key === 'Escape') {
      // A lookup can still be in flight while no local entries are visible.
      const visible = list.value.length > 0 || !!argumentHelp.value
      hidden = readLine()
      hide()
      if (!visible) return true
    } else if (!list.value.length) return true
    else if (e.key === 'ArrowRight' && ghost.value && opts.preferences.hintRight !== 'shell')
      accept(index.value, e.ctrlKey || opts.preferences.hintRight === 'word')
    else if (e.ctrlKey) return true
    else if (tabAccept.value && e.key === 'Tab') accept(index.value)
    else if (expanded.value && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      remote.cancel()
      index.value =
        (index.value + list.value.length + (e.key === 'ArrowUp' ? -1 : 1)) % list.value.length
      selection()
      term.element?.parentElement?.parentElement
        ?.querySelectorAll('.live-hints button')
        [index.value]?.scrollIntoView({ block: 'nearest' })
    } else {
      hide()
      return true
    }
    e.preventDefault()
    e.stopPropagation()
    return false
  }
  function parsed() {
    if (tab.target.type === 'local') {
      if (awaitLocalPrompt || localStart) localPaint()
      if (localStart || awaitLocalPrompt) return
    }
    // Prefer a valid marked input, even when PS1 also looks like a stock prompt.
    // If a nested SSH session returns to an unmarked shell, discard the stale
    // anchor only after observing a fresh, empty prompt in the normal buffer.
    if (
      !prompt &&
      !execution &&
      normal() &&
      tab.target.type === 'ssh' &&
      (!start || readLine() === undefined)
    ) {
      tab.nativeReady = native.observe()
      if (tab.nativeReady) {
        if (start) {
          start.dispose()
          start = undefined
          echoLength = 0
        }
        tab.shellReady = false
      }
    }
    if (!start && !tab.nativeReady) {
      stopPreview()
      return hide()
    }
    waiting = false
    if (preview.suffix.value) {
      preview.reconcile(canShow() ? readLine() : undefined)
      if (preview.suffix.value) position()
    }
    refresh()
  }
  const focused = () => refresh()
  function mount() {
    tab.lastResult = undefined
    tab.shellReady = false
    events.push(
      term.parser.registerOscHandler(133, marker),
      term.onKey(({ key, domEvent: e }) => {
        keyboard =
          !!predicting() &&
          key.length === 1 &&
          e.key === key &&
          !e.isComposing &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey
      }),
      term.onData(sent),
      term.onWriteParsed(parsed),
      term.onScroll(() => {
        if (!opts.active || !opts.visible) return
        if (preview.suffix.value) stopPreview()
        const b = term.buffer.active
        if (b.viewportY !== b.baseY) {
          scrollWork.clear()
          if (!scrolledAway) hide()
          scrolledAway = true
        } else if (scrolledAway || list.value.length || argumentHelp.value) {
          scrolledAway = false
          scrollWork.schedule()
        }
      }),
      term.onResize(() => {
        stopPreview()
        focused()
      }),
      term.buffer.onBufferChange(() => {
        clearLocal()
        forget()
        interrupt()
      }),
    )
    term.attachCustomKeyEventHandler(key)
    term.textarea?.addEventListener('focus', focused)
    term.textarea?.addEventListener('blur', clearFocus)
  }
  watch(
    () => opts.preferences,
    (p) => {
      if (!p.autoComplete || !p.hintHistory) tab.recentCommands = []
    },
  )
  watch(() => [opts.visible, opts.active, opts.preferences], focused, { flush: 'post' })
  watch(
    () => tab.phase,
    (phase) => {
      if (phase !== 'online') reset()
      else parsed()
    },
  )
  onBeforeUnmount(() => {
    events.forEach((e) => e.dispose())
    term.textarea?.removeEventListener('focus', focused)
    term.textarea?.removeEventListener('blur', clearFocus)
    reset()
  })
  return {
    remote,
    previewText: preview.suffix,
    inputAnchor: () => {
      if (!normal() || !opts.active || !opts.visible) return
      if (start && !start.isDisposed && readLine() !== undefined)
        return { row: start.line, column: col }
      return tab.nativeReady ? native.inputAnchor() : undefined
    },
    layout: () => {
      if (list.value.length || argumentHelp.value || preview.suffix.value) position(true)
    },
    reportCwd: (path?: string) => {
      reportedDirectory = path
    },
    mount,
    confirmRisk(line: string) {
      if (!normal() || !opts.active || readLine() !== line || isReadOnly(tab.target)) return false
      if (tab.nativeReady) {
        echoLength = 0
        native.submit()
        tab.lastResult = undefined
        tab.nativeReady = false
      }
      hide()
      return true
    },
    forget,
    blocks,
    running,
    list,
    argumentHelp,
    index,
    expanded,
    tabAccept,
    compactList,
    ghostStyle,
    listStyle,
    ghost,
    displayParts,
    accept,
  }
}
