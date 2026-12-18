export const acceptable = (p: string) =>
  p.startsWith('/') &&
  p.length <= 4096 &&
  !p.startsWith('//') &&
  !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(p) &&
  !p.split('/').some((s) => s === '.' || s === '..')
export function cwd(raw: string, host: string) {
  const match = /^file:\/\/([^/]*)(\/.*)$/u.exec(raw)
  if (
    !match ||
    (match[1] &&
      match[1].toLowerCase() !== host.toLowerCase() &&
      match[1].toLowerCase() !== '[' + host.toLowerCase() + ']')
  )
    return
  try {
    const path = decodeURIComponent(match[2])
    if (acceptable(path)) return path
  } catch {
    return
  }
}
export const quoted = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'"
let internal: { connection: string; path: string } | undefined
export function startDrag(event: DragEvent, connection: string, path: string) {
  if (!acceptable(path) || !event.dataTransfer) {
    event.preventDefault()
    return
  }
  internal = { connection, path }
  event.dataTransfer.setData('application/x-tideterm-path', connection)
  event.dataTransfer.effectAllowed = 'copy'
}
export function endDrag() {
  internal = undefined
}
export function takePath(event: DragEvent, connection: string) {
  const token = internal
  endDrag()
  if (
    token?.connection === connection &&
    event.dataTransfer?.getData('application/x-tideterm-path') === connection
  )
    return quoted(token.path)
}

export type Crumb = { label: string; path: string }

// Preserve the actual path syntax returned by the directory browser. A local
// UNC share or Windows drive is one indivisible root, as is a POSIX slash.
export function breadcrumbs(path: string, local: boolean): Crumb[] {
  if (!path) return []
  const root = local
    ? path.match(
        /^(?:\\\\\?\\UNC\\[^\\/]+[\\/][^\\/]+[\\/]?|\\\\\?\\[A-Za-z]:[\\/]|[A-Za-z]:[\\/]|(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+[\\/]?|\/)/i,
      )?.[0]
    : path.startsWith('/')
      ? '/'
      : undefined
  if (!root) return [{ label: path, path }]
  const result: Crumb[] = [{ label: root, path: root }]
  const tail = path.slice(root.length)
  for (const part of tail.matchAll(local ? /[^\\/]+/g : /[^/]+/g)) {
    result.push({
      label: part[0],
      path: path.slice(0, root.length + (part.index ?? 0) + part[0].length),
    })
  }
  result[result.length - 1].path = path
  return result
}
