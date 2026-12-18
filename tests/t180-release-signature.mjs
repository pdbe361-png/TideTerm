import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { center, back, ipc } from './ops.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
function signedFixture() {
  if (process.env.TIDE_SIGNED_FIXTURE) return resolve(process.env.TIDE_SIGNED_FIXTURE)
  const base = join(
    process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)',
    'Microsoft/EdgeWebView/Application',
  )
  if (existsSync(base)) {
    for (const version of readdirSync(base)
      .filter((value) => /^\d+\./.test(value))
      .sort()
      .reverse()) {
      const candidate = join(base, version, 'msedgewebview2.exe')
      if (existsSync(candidate)) return candidate
    }
  }
  throw Error('Provide an Authenticode-signed PE fixture via TIDE_SIGNED_FIXTURE')
}

function tamperText(bytes) {
  const pe = bytes.readUInt32LE(0x3c)
  const sectionCount = bytes.readUInt16LE(pe + 6)
  const start = pe + 24 + bytes.readUInt16LE(pe + 20)
  for (let i = 0; i < sectionCount; i++) {
    const offset = start + i * 40
    if (bytes.toString('ascii', offset, offset + 5) === '.text') {
      const raw = bytes.readUInt32LE(offset + 20)
      assert.ok(raw > 0 && raw < bytes.length)
      bytes[raw] ^= 1
      return bytes
    }
  }
  throw Error('Signed fixture has no .text section')
}

await desktop(
  async function nativeReleaseVerification(p, root) {
    await output(p, '中文回显')
    const verify = (path, expected = sha(readFileSync(path))) =>
      ipc(p, 'verify_release', { expected, testPath: path })
    const unsigned = resolve(process.env.TIDE_EXE || 'src-tauri/target/debug/tideterm.exe')
    const current = await verify(unsigned)
    assert.equal(current.matched, true)
    assert.equal(current.signature.state, 'unsigned')
    assert.equal(current.signature.publisher, null)
    assert.equal((await verify(unsigned, '0'.repeat(64))).matched, false)
    await assert.rejects(verify(unsigned, 'invalid'), /invalid/)
    const signed = signedFixture()
    const valid = await verify(signed)
    assert.equal(valid.matched, true)
    assert.ok(
      ['trusted', 'revocationUnknown'].includes(valid.signature.state),
      JSON.stringify(valid.signature),
    )
    if (valid.signature.state === 'trusted') assert.ok(valid.signature.publisher)
    console.log(
      'T180 signed system fixture:',
      valid.signature.state,
      valid.signature.publisher ?? '(revocation cache incomplete)',
    )
    const changed = join(root, 'tampered.exe')
    writeFileSync(changed, tamperText(readFileSync(signed)))
    const tampered = await verify(changed)
    assert.equal(tampered.matched, true)
    assert.equal(tampered.signature.state, 'invalid')
    const zip = join(root, 'empty.zip')
    writeFileSync(zip, Buffer.from('504b0506000000000000000000000000000000000000', 'hex'))
    assert.equal((await verify(zip)).signature.state, 'notApplicable')

    await center(p, '配置与版本')
    await p.getByText('发布文件校验', { exact: true }).waitFor()
    await p
      .getByText('安装程序同时按 Windows 本机证书和吊销缓存验证签名。', { exact: false })
      .waitFor()
    await back(p)
    console.log(
      'T180 unsigned executable, signed PE, changed PE with recomputed SHA-256, hash mismatch and ZIP verification OK',
    )
  },
  { graceful: true },
)
