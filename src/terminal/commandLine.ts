// Parse only complete words before the cursor. Never evaluate substitutions,
// expand aliases, or look up remote files to produce a completion.
export function commandLine(input: string) {
  const tokens: { value: string; at: number }[] = []
  let quote = '',
    escape = false,
    begin = -1
  function end(i: number) {
    if (begin >= 0) tokens.push({ value: input.slice(begin, i), at: begin })
    begin = -1
  }
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (escape) {
      escape = false
      continue
    }
    if (c === '\\' && quote !== "'") {
      escape = true
      if (begin < 0) begin = i
      continue
    }
    if (quote) {
      if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      if (begin < 0) begin = i
      continue
    }
    if ('|;&'.includes(c)) {
      tokens.length = 0
      begin = -1
      continue
    }
    if (c === ' ') {
      end(i)
      continue
    }
    if ('()<>\x60\n\r'.includes(c) || (c === '#' && begin < 0)) return
    if (begin < 0) begin = i
  }
  if (quote || escape) return
  const fragment = begin < 0 ? '' : input.slice(begin)
  const prefix = input.slice(0, input.length - fragment.length)
  if (tokens[0]?.value === 'sudo') {
    tokens.shift()
    while (tokens[0]?.value.startsWith('-')) {
      const opt = tokens.shift()!.value
      if (['-u', '-g', '-h'].includes(opt)) {
        if (!tokens.length) return
        tokens.shift()
      } else if (!/^-(?:n|E|H|i|-)$/.test(opt)) return
    }
  }
  const done = tokens.map((t) => t.value)
  return { done, fragment, prefix, lead: input.slice(0, tokens[0]?.at ?? prefix.length) }
}

export function ownershipPosition(
  words: string[],
): 'identity' | 'from' | 'reference' | 'path' | undefined {
  const [command, ...args] = words
  if (command !== 'chown' && command !== 'chgrp') return
  let identity = false
  let options = true
  for (let i = 0; i < args.length; i++) {
    const word = args[i]
    if (options && word === '--') {
      options = false
      continue
    }
    if (options && (word === '--reference' || word.startsWith('--reference='))) {
      if (word === '--reference' && !args[++i]) return 'reference'
      if (word === '--reference=') return
      identity = true
      continue
    }
    if (options && command === 'chown' && (word === '--from' || word.startsWith('--from='))) {
      if (word === '--from' && !args[++i]) return 'from'
      if (word === '--from=') return
      continue
    }
    if (options && word.startsWith('-')) {
      if (
        !/^(?:-[RcvfhHLP]+|--(?:recursive|changes|verbose|silent|quiet|no-dereference|dereference|preserve-root|no-preserve-root))$/.test(
          word,
        )
      )
        return
      continue
    }
    if (!identity) {
      const name = /^[+\w.@-]+$/u
      const parts = word.split(':')
      if (
        command === 'chgrp'
          ? !name.test(word)
          : parts.length > 2 ||
            !parts.some(Boolean) ||
            !parts.every((part) => !part || name.test(part))
      )
        return
      identity = true
    }
  }
  return identity ? 'path' : 'identity'
}
