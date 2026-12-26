import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { name, version, repository } = read('package.json')
const { GITHUB_REF_NAME: tag, GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: out } = process.env
assert.equal(name, '@mors-rp/engine')
assert.equal(tag, 'engine-v' + version, 'Tag must match ' + name + '@' + version)
assert.equal(
  repository.url,
  'git+https://github.com/' + repo + '.git',
  'Unexpected repository for provenance',
)

const response = await fetch('https://registry.npmjs.org/@mors-rp%2fengine', {
  signal: AbortSignal.timeout(30000),
})
if (!response.ok && response.status !== 404) throw Error('npm registry HTTP ' + response.status)
const exists = response.ok && Object.hasOwn((await response.json()).versions, version)
if (exists) {
  console.log(name + '@' + version + ' is already on npm. Skipping.')
} else {
  assert.equal(process.env.REPO_PRIVATE, 'false', 'Provenance requires a public repository')
  const dep = read('package.json').dependencies['@mors-rp/logic']
  const locked = read('package-lock.json').packages['node_modules/@mors-rp/logic']
  assert.ok(!existsSync('vendor/logic'), 'Remove the bootstrap archive after Logic is published')
  assert.equal(dep, '0.3.0', 'The release requires Logic 0.3.0')
  assert.equal(locked?.version, dep, 'Pin Logic to the registry version')
  assert.equal(locked.resolved, 'https://registry.npmjs.org/@mors-rp/logic/-/logic-' + dep + '.tgz')
  assert.match(locked.integrity, /^sha512-/)
  assert.ok(read('vendor/mors/tests/logic/logic-cases.json').rows.length >= 775, 'Update the MORS pin')
}
appendFileSync(out, 'stage=' + !exists + '\n')
