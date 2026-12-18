// Recognize common destructive or disruptive command patterns in a visible
// shell line. This is a confirmation aid; the server still owns permissions.
const patterns = [
  /(?:^|[\s;|&()])(?:rm|rmdir|shred|mkfs(?:\.\w+)?|wipefs|fdisk|parted|shutdown|reboot|poweroff|halt|killall|pkill)(?:\s|$)/i,
  /(?:^|[\s;|&()])dd\s+[^\r\n]*\bof=/i,
  /(?:^|[\s;|&()])(?:chmod|chown)\s+[^\r\n]*(?:-[^\s]*R|--recursive)/i,
  /\bsystemctl\s+(?:stop|restart|disable|mask)\b/i,
  /\bdocker\s+(?:(?:system|volume|image|container)\s+prune|rm|rmi|stop|restart)\b/i,
  /\bkubectl\s+(?:delete|drain|scale|rollout\s+restart)\b/i,
  /\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)\b/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-[^\s]*f)\b/i,
  /\b(?:apt(?:-get)?|yum|dnf)\s+(?:remove|purge|erase)\b/i,
  /(?:>|>>)\s*\/dev\/(?:sd|vd|nvme|mmcblk)/i,
]
export const riskyCommand = (line: string) => patterns.some((pattern) => pattern.test(line))
