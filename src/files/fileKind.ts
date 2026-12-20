import type { Entry } from './browser'

export type FileKind =
  | 'folder'
  | 'symlink'
  | 'special'
  | 'file'
  | 'javascript'
  | 'typescript'
  | 'json'
  | 'markdown'
  | 'python'
  | 'go'
  | 'rust'
  | 'web'
  | 'style'
  | 'vue'
  | 'code'
  | 'config'
  | 'lock'
  | 'shell'
  | 'package'
  | 'database'
  | 'image'
  | 'archive'
  | 'text'
  | 'log'
  | 'pdf'
  | 'spreadsheet'
  | 'document'
  | 'presentation'
  | 'audio'
  | 'video'
  | 'key'
  | 'binary'

const names = new Map<string, FileKind>([
  ['package-lock.json', 'lock'],
  ['npm-shrinkwrap.json', 'lock'],
  ['pnpm-lock.yaml', 'lock'],
  ['bun.lockb', 'lock'],
  ['dockerfile', 'package'],
  ['containerfile', 'package'],
  ['makefile', 'shell'],
  ['gnumakefile', 'shell'],
  ['cmakelists.txt', 'code'],
  ['.bashrc', 'shell'],
  ['.zshrc', 'shell'],
  ['.profile', 'shell'],
  ['.bash_profile', 'shell'],
  ['.gitignore', 'config'],
  ['.gitattributes', 'config'],
  ['.gitmodules', 'config'],
  ['.dockerignore', 'config'],
  ['.npmrc', 'config'],
  ['.yarnrc', 'config'],
  ['.editorconfig', 'config'],
  ['readme', 'markdown'],
  ['changelog', 'markdown'],
  ['license', 'text'],
  ['licence', 'text'],
  ['id_rsa', 'key'],
  ['id_ed25519', 'key'],
  ['id_ecdsa', 'key'],
  ['authorized_keys', 'key'],
  ['core', 'binary'],
])

const extensionGroups: Partial<Record<FileKind, string>> = {
  javascript: 'js jsx mjs cjs',
  typescript: 'ts tsx mts cts',
  json: 'json jsonc jsonl ndjson',
  markdown: 'md markdown mdx',
  python: 'py pyw pyi',
  go: 'go',
  rust: 'rs',
  web: 'html htm xhtml',
  style: 'css scss sass less styl',
  vue: 'vue svelte',
  code: 'c cc cpp cxx h hpp java kt kts cs rb php swift dart scala lua pl r ex exs vb groovy asm',
  config: 'yaml yml toml ini cfg conf config properties xml env service socket timer',
  lock: 'lock',
  shell: 'sh bash zsh fish ps1 psm1 bat cmd',
  package: 'deb rpm apk msi',
  database: 'sql db sqlite sqlite3 mdb dump',
  image: 'png jpg jpeg gif webp svg ico bmp avif tiff tif heic',
  archive: 'zip tar tgz gz bz2 xz zst rar 7z',
  text: 'txt text rst adoc',
  log: 'log out',
  pdf: 'pdf',
  spreadsheet: 'csv tsv xls xlsx ods',
  document: 'doc docx odt rtf',
  presentation: 'ppt pptx odp',
  audio: 'mp3 wav flac ogg aac m4a opus',
  video: 'mp4 mov mkv avi webm m4v wmv',
  key: 'pem key pub crt cer pfx p12 asc',
  binary: 'exe dll so dylib bin o obj a class wasm dat',
}
const extensions = new Map<string, FileKind>()
for (const [kind, values] of Object.entries(extensionGroups)) {
  for (const extension of values.split(' ')) extensions.set(extension, kind as FileKind)
}

// A display hint derived purely from the directory entry. No file reads or
// remote requests are needed, and directories/special entries take precedence.
export function fileKind(entry: Pick<Entry, 'name' | 'dir' | 'special' | 'symlink'>): FileKind {
  if (entry.symlink) return 'symlink'
  if (entry.special) return 'special'
  if (entry.dir) return 'folder'
  const name = entry.name.toLowerCase()
  const exact = names.get(name)
  if (exact) return exact
  if (name === '.env' || name.startsWith('.env.')) return 'config'
  if (/^core\.\d+$/.test(name)) return 'binary'
  if (/\.log\.\d+$/.test(name)) return 'log'
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (extensions.get(name.slice(dot + 1)) ?? 'file') : 'file'
}
