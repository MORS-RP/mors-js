// One-time transition after a maintainer approves Logic 0.2.0 on npm.
// Verify the registry, lock, and exact upstream delta before replacing any tracked inputs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const registry = 'https://registry.npmjs.org/'
const name = '@mors-rp/logic'
const version = '0.2.0'
const revision = 'ea67eb491f90d0124e325f029590027ee48808f5'
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const text = (file) => readFileSync(file, 'utf8').trim()
const bootstrap = ['README.md', 'SHA256SUMS', 'mors-rp-logic-0.1.0.tgz']
const clean = () => {
  const paths = ['package.json', 'package-lock.json', 'vendor']
  assert.equal(
    execFileSync('git', ['status', '--porcelain', '--', ...paths], { encoding: 'utf8' }),
    '',
    'Commit or set aside changes to the lock, manifest or vendor files first',
  )
  assert.deepEqual(readdirSync('vendor/logic').sort(), bootstrap)
}
async function download(url) {
  const result = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!result.ok) throw Error(url + ' returned HTTP ' + result.status + '. No changes applied.')
  return result
}
if (read('package.json').dependencies[name] === version && text('vendor/MORS_COMMIT') === revision) {
  console.log('Logic and MORS are already updated.')
  process.exit(0)
}
clean()
const info = await (await download(registry + '@mors-rp%2flogic/' + version)).json()
assert.equal(info.name, name)
assert.equal(info.version, version)
assert.equal(info.repository?.url, 'git+https://github.com/MORS-RP/mors-logic-rs.git')
assert.equal(info.dist.tarball, registry + '@mors-rp/logic/-/logic-' + version + '.tgz')
assert.match(info.dist.integrity, /^sha512-/)
const dir = mkdtempSync(join(tmpdir(), 'mors-registry-'))
try {
  const files = ['package.json', 'package-lock.json']
  for (const file of files) copyFileSync(file, join(dir, file))
  const npm = (...args) =>
    execFileSync(
      'npm',
      [...args, '--registry=' + registry, '--ignore-scripts', '--no-fund', '--no-audit'],
      { cwd: dir, stdio: 'inherit' },
    )
  npm('install', '--package-lock-only', '--save-exact', name + '@' + version)
  const lock = read(join(dir, 'package-lock.json')).packages['node_modules/' + name]
  assert.equal(lock.version, version)
  assert.equal(lock.resolved, info.dist.tarball)
  assert.equal(lock.integrity, info.dist.integrity)
  npm('ci', '--omit=dev')
  assert.equal(read(join(dir, 'node_modules', name, 'package.json')).version, version)

  // Only these six inputs changed between the two upstream pins.
  const changed = new Map()
  for (const path of [
    'spec/logic/0.1/spec.md',
    'spec/preset/0.1/spec.md',
    'spec/trace/0.3/spec.md',
    'tests/FORMAT.md',
    'tests/README.md',
    'tests/logic/logic-cases.json',
  ]) {
    const response = await download(
      'https://raw.githubusercontent.com/MORS-RP/mors/' + revision + '/' + path,
    )
    changed.set('mors/' + path, Buffer.from(await response.arrayBuffer()))
  }
  const sums = text('vendor/SHA256SUMS')
    .split('\n')
    .map((line) => {
      const file = line.slice(66)
      return sha256(changed.get(file) ?? readFileSync('vendor/' + file)) + '  ' + file + '\n'
    })
    .join('')
  assert.equal(
    sha256(sums),
    '883235e978e5f147214043fa9a1c01a74dbb6742789466c3d95e0bf1bdde29e9',
    'Unexpected MORS files',
  )
  clean()
  for (const file of files) copyFileSync(join(dir, file), file)
  for (const [path, data] of changed) writeFileSync('vendor/' + path, data)
  writeFileSync('vendor/SHA256SUMS', sums)
  writeFileSync('vendor/MORS_COMMIT', revision + '\n')
  for (const file of bootstrap) unlinkSync(join('vendor/logic', file))
  rmdirSync('vendor/logic')
  console.log(
    'Updated the registry lock and MORS pin. Run npm ci and the full conformance suite before tagging.',
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
