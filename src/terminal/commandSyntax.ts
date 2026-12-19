export type CommandTone =
  | 'command'
  | 'option'
  | 'quoted'
  | 'path'
  | 'variable'
  | 'operator'
  | 'number'
  | 'comment'
  | 'assignment'
export type CommandToken = { from: number; to: number; tone: CommandTone }
export type CommandContinuation = { quote?: string; expectCommand: boolean; pending: boolean }
export type CommandSyntax = { tokens: CommandToken[]; continuation?: CommandContinuation }

const wrappers = new Set(['sudo', 'env', 'time', 'exec', 'command', 'nohup', 'builtin'])
const keywords = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'in',
  'do',
  'done',
  'while',
  'until',
  'case',
  'esac',
  'function',
  'select',
  '!',
])
const operatorPattern = /^(?:&&|\|\||<<-|<<<|>>|<<|&>|[|&;()<>])/
const variablePattern = /^\$(?:\{[^}\r\n]{0,128}\}?|[A-Za-z_][A-Za-z0-9_]*|[0-9?#!@$*_-])/
const maxLength = 16 * 1024
const maxTokens = 512

// Display-only, bounded lexer for common shell command lines. It never runs a
// command or interprets variable values. Incomplete quotes and operators carry
// the minimum lexical state needed for a following continuation row.
export function commandSyntax(text: string, previous?: CommandContinuation): CommandSyntax {
  const tokens: CommandToken[] = []
  if (text.length > maxLength) return { tokens }
  let index = 0,
    expectCommand = previous?.expectCommand ?? true
  let pending = previous?.pending ?? false,
    quote = previous?.quote
  function add(from: number, to: number, tone?: CommandTone) {
    if (tone && to > from) tokens.push({ from, to, tone })
  }
  function quoted(start: number, opening: string, continued = false) {
    index = continued ? start : start + 1
    let closed = false
    while (index < text.length) {
      const char = text[index++]
      if (opening !== "'" && char === '\\' && index < text.length) index++
      else if (char === opening) {
        closed = true
        break
      }
    }
    add(start, index, 'quoted')
    quote = closed ? undefined : opening
    pending = false
    expectCommand = false
  }
  if (quote) quoted(0, quote, true)
  while (index < text.length && tokens.length < maxTokens && !quote) {
    const start = index,
      char = text[index]
    if (/\s/.test(char)) {
      index++
      continue
    }
    if (char === '#' && (index === 0 || /\s|[;|&]/.test(text[index - 1]))) {
      add(start, text.length, 'comment')
      break
    }
    if (char === '"' || char === "'" || char === '`') {
      quoted(start, char)
      continue
    }
    if (char === '\\' && index === text.length - 1) {
      add(start, ++index, 'operator')
      pending = true
      continue
    }
    const operator = text.slice(index).match(operatorPattern)?.[0]
    if (operator) {
      index += operator.length
      add(start, index, 'operator')
      expectCommand = /^(?:&&|\|\||[|&;(])$/.test(operator)
      pending = /^(?:&&|\|\||\||>|>>|<|<<|<<-|<<<|&>|\()$/.test(operator)
      continue
    }
    const variable = char === '$' ? text.slice(index).match(variablePattern)?.[0] : undefined
    if (variable) {
      index += variable.length
      add(start, index, 'variable')
      expectCommand = false
      pending = false
      continue
    }
    // The unquoted word ends at whitespace, shell punctuation, or a quoted
    // fragment. An escaped delimiter belongs to the word.
    while (index < text.length) {
      const current = text[index]
      if (current === '\\' && index + 1 < text.length) {
        index += 2
        continue
      }
      if (current === '\\' && index + 1 === text.length) break
      if (/[\s;|&()<>"'`]/.test(current)) break
      if (current === '$' && index > start) break
      index++
    }
    if (index === start) {
      index++
      continue
    }
    const word = text.slice(start, index)
    const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(word)
    if (assignment) {
      add(start, start + assignment[0].length, 'assignment')
      if (word.length > assignment[0].length) add(start + assignment[0].length, index, 'path')
      pending = false
      continue
    }
    if (keywords.has(word)) {
      add(start, index, 'operator')
      expectCommand = /^(?:if|then|elif|else|do|while|until|!)$/.test(word)
    } else if (/^-{1,2}[\w?]/.test(word)) {
      add(start, index, 'option')
    } else if (expectCommand) {
      add(start, index, 'command')
      expectCommand = wrappers.has(word)
    } else if (/^(?:[~/]|\.\.?[\/\\]|[A-Za-z]:[\\/])|\//.test(word)) {
      add(start, index, 'path')
    } else if (/^\d+(?:\.\d+)?$/.test(word)) add(start, index, 'number')
    pending = false
  }
  return { tokens, continuation: quote || pending ? { quote, expectCommand, pending } : undefined }
}
