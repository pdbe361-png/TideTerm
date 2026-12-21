// Discard suspicious commands rather than keeping partially redacted tokens.
const opaque = /[A-Za-z0-9_+/=-]{34,}/
function opaqueToken(word: string) {
  if (!opaque.test(word)) return false
  const path = word.replace(/^['"]|['"]$/g, '')
  // A normal path can contain many short names separated by slashes. Keep
  // checking each component for opaque tokens and leave all other filters on.
  if (!/^(?:\/|\.{1,2}\/|~\/)[\p{L}\p{N}_.\/-]+$/u.test(path)) return true
  const parts = path
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..' && part !== '~')
  if (parts.length < 2 || !parts.some((part) => /^[a-z][a-z0-9_.-]*$/.test(part))) return true
  return parts.some((part) => opaque.test(part))
}
export function confidential(s: string) {
  return (
    /(?:\b(?:otp|pin|totp|verification[ _-]?code|passcode|ssh-add|chpasswd|keychain)\b|验证码|动态码|(?:^|\s)(?:curl|wget)\b.*\s-(?:H|u)\s|(?:^|\s)(?:docker|podman)\s+login\b|(?:^|\s)(?:read|stty)\s|private[ _-]?key|pass(?:word|wd|phrase)|secret|token|authorization[: ]|bearer\s|api[._-]?key|access[._-]?key|sshpass|credential|口令|私钥|密码|令牌|密钥|cookie|--auth\b|--header\b|(?:^|\s)-[pP]\S+|(?:^|\s)-u\s+\S+:\S+|:\/\/[^/\s]*@|(?:^|\s)[\w-]+=\S+|(?:mysql|redis-cli)\b.*\s-(?:p|a)\b)/i.test(
      s,
    ) ||
    (opaque.test(s) && s.split(/\s+/).some(opaqueToken))
  )
}
export function permitted(s: string) {
  return (
    !!s.trim() &&
    s.trimStart() === s &&
    !/[\x00-\x1f\x7f\u0080-\u009f\u202a-\u202e\u2066-\u2069]/.test(s) &&
    new TextEncoder().encode(s).length <= 2048 &&
    !confidential(s)
  )
}
