import { expect, it } from 'vitest'
import { renderAiMarkdown } from '../src/ops/aiMarkdown'

const labels = {
  copyCode: 'Copy code',
  copyCommand: 'Copy command',
  fill: 'Fill command',
  code: 'Code',
  image: 'Image',
}
it('T285 renders Markdown headings, lists, tables, emphasis and language-tagged code', () => {
  const reply = [
    '# Diagnosis',
    '',
    '- **Check** the disk',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```bash',
    'pwd',
    '```',
    '',
    '```json',
    '{"ok": true}',
    '```',
  ].join('\n')
  const rendered = renderAiMarkdown(reply, labels)
  expect(rendered.html).toContain('<h1>Diagnosis</h1>')
  expect(rendered.html).toContain('<strong>Check</strong>')
  expect(rendered.html).toContain('<table>')
  expect(rendered.html).toContain('hljs-attr')
  expect(rendered.blocks.map((block) => block.command || null)).toEqual(['pwd', null])
})
it('T285 treats model HTML, links, and images as inert data and bounds highlight work', () => {
  const reply = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[Open](https://example.invalid/path)',
    '![Preview](https://example.invalid/image.png)',
    '[Unsafe](javascript:alert(1))',
    '```sh',
    'printf first',
    'printf second',
    '```',
    '```html',
    '<img src=x onerror=alert(2)>',
    '```',
  ].join('\n\n')
  const rendered = renderAiMarkdown(reply, labels)
  expect(rendered.html).not.toMatch(/<script\b|<img\b|<a\s/i)
  expect(rendered.html).toContain('ai-md-link')
  expect(rendered.html).toContain('ai-md-image')
  expect(rendered.blocks.every((block) => block.command === undefined)).toBe(true)
  const huge = renderAiMarkdown('x'.repeat(256 * 1024) + '<script>', labels)
  expect(huge.html).toContain('&lt;script&gt;')
  expect(huge.blocks).toHaveLength(0)
})
