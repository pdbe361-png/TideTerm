import MarkdownIt, { type RendererRule } from 'markdown-it'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import powershell from 'highlight.js/lib/languages/powershell'
import json from 'highlight.js/lib/languages/json'
import yaml from 'highlight.js/lib/languages/yaml'
import python from 'highlight.js/lib/languages/python'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import sql from 'highlight.js/lib/languages/sql'
import nginx from 'highlight.js/lib/languages/nginx'
import ini from 'highlight.js/lib/languages/ini'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'

for (const [name, language] of Object.entries({
  bash,
  powershell,
  json,
  yaml,
  python,
  javascript,
  typescript,
  sql,
  nginx,
  ini,
  dockerfile,
  xml,
  css,
}))
  hljs.registerLanguage(name, language)

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, maxNesting: 24 })
const escape = md.utils.escapeHtml
const shellLanguages = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'ps1'])
const aliases: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  ps1: 'powershell',
  yml: 'yaml',
  py: 'python',
  js: 'javascript',
  ts: 'typescript',
  html: 'xml',
}
export type CodeBlock = { text: string; command?: string; language: string }
type Labels = { copyCode: string; copyCommand: string; fill: string; code: string; image: string }
type RenderContext = { blocks: CodeBlock[]; labels: Labels; highlightBudget: number }

function shellCommand(language: string, content: string) {
  const command = content.trim()
  return shellLanguages.has(language) &&
    command &&
    command.length <= 4096 &&
    !/[\r\n\x00-\x1f\x7f]/.test(command)
    ? command
    : undefined
}
const renderCode: RendererRule = (tokens, index, _options, env) => {
  const token = tokens[index]
  const context = env as RenderContext
  const raw = token.content
  const language = token.type === 'fence' ? token.info.trim().split(/\s+/)[0].toLowerCase() : ''
  const lang = aliases[language] || language
  let colored = escape(raw)
  if (
    lang &&
    hljs.getLanguage(lang) &&
    raw.length <= 16384 &&
    raw.length <= context.highlightBudget
  ) {
    context.highlightBudget -= raw.length
    try {
      colored = hljs.highlight(raw, { language: lang, ignoreIllegals: true }).value
    } catch {
      /* escaped fallback */
    }
  }
  const label = escape(language.slice(0, 32) || context.labels.code)
  if (context.blocks.length >= 200)
    return '<pre class="ai-code-content"><code>' + colored + '</code></pre>'
  const id = context.blocks.length
  const command = token.type === 'fence' ? shellCommand(language, raw) : undefined
  context.blocks.push({ text: raw, command, language })
  const copy = escape(command ? context.labels.copyCommand : context.labels.copyCode)
  const fill = command
    ? '<button type="button" disabled data-ai-action="fill" data-ai-block="' +
      id +
      '">' +
      escape(context.labels.fill) +
      '</button>'
    : ''
  return (
    '<figure class="ai-code-block"><figcaption><span>' +
    label +
    '</span><button type="button" data-ai-action="copy" data-ai-block="' +
    id +
    '">' +
    copy +
    '</button>' +
    fill +
    '</figcaption><pre class="ai-code-content"><code class="hljs">' +
    colored +
    '</code></pre></figure>'
  )
}
md.renderer.rules.fence = renderCode
md.renderer.rules.code_block = renderCode
// AI content can be selected and copied. It cannot navigate the WebView or
// load external images simply because a model included Markdown links.
md.renderer.rules.link_open = (tokens, index) =>
  '<span class="ai-md-link" title="' + escape(String(tokens[index].attrGet('href') || '')) + '">'
md.renderer.rules.link_close = () => '</span>'
md.renderer.rules.image = (tokens, index, _options, env) => {
  const labels = (env as RenderContext).labels
  return (
    '<span class="ai-md-image">' + escape(labels.image + ' · ' + tokens[index].content) + '</span>'
  )
}

export function renderAiMarkdown(text: string, labels: Labels) {
  const context: RenderContext = { labels, blocks: [], highlightBudget: 65536 }
  if (text.length > 256 * 1024)
    return {
      html: '<pre class="ai-code-content">' + escape(text) + '</pre>',
      blocks: context.blocks,
    }
  return { html: md.render(text, context), blocks: context.blocks }
}
