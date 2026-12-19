import { expect, it } from 'vitest'
import { fileKind, type FileKind } from '../src/files/fileKind'

const entry = (name: string) => ({ name, dir: false, special: false })

it('T210 classifies source files and configuration names without opening them', () => {
  const examples: Record<string, FileKind> = {
    'create-table.js': 'javascript',
    'ecosystem.config.js': 'javascript',
    'instrumentation.ts': 'typescript',
    'medusa-config.ts': 'typescript',
    'jest.config.js': 'javascript',
    'test-analytics-api.js': 'javascript',
    'package-lock.json': 'lock',
    'package.json': 'json',
    'README.md': 'markdown',
    'tsconfig.json': 'json',
    'tsconfig.ops-bin.json': 'json',
    'yarn.lock': 'lock',
    'pnpm-lock.yaml': 'lock',
    'script.PY': 'python',
    'main.go': 'go',
    'lib.rs': 'rust',
    Dockerfile: 'package',
    '.gitignore': 'config',
    '.env.production': 'config',
    'styles.scss': 'style',
    'app.vue': 'vue',
    'index.html': 'web',
    core: 'binary',
    'core.234': 'binary',
    'server.log.1': 'log',
  }
  for (const [name, kind] of Object.entries(examples))
    expect(fileKind(entry(name)), name).toBe(kind)
})

it('T210 handles document, media, archives, keys, unknown files and directory priority', () => {
  const examples: Record<string, FileKind> = {
    'data.csv': 'spreadsheet',
    'notes.txt': 'text',
    'manual.pdf': 'pdf',
    'document.docx': 'document',
    'slides.pptx': 'presentation',
    'picture.PNG': 'image',
    'video.mp4': 'video',
    'audio.flac': 'audio',
    'archive.tar.gz': 'archive',
    'database.sqlite3': 'database',
    'run.sh': 'shell',
    'cert.pem': 'key',
    'utility.exe': 'binary',
    'unknown.weird': 'file',
    file: 'file',
    'file.__proto__': 'file',
    '.unknown': 'file',
    '路径说明.md': 'markdown',
  }
  for (const [name, kind] of Object.entries(examples))
    expect(fileKind(entry(name)), name).toBe(kind)
  expect(fileKind({ ...entry('config.json'), dir: true })).toBe('folder')
  expect(fileKind({ ...entry('run.sh'), special: true })).toBe('special')
})
