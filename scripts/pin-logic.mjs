// Pin one locally built Logic archive without leaking a file: dependency to consumers.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
const pkg = json('package.json')
const lock = json('package-lock.json')
const archives = readdirSync('vendor/logic').filter((name) => name.endsWith('.tgz'))
const version = /^mors-rp-logic-(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.tgz$/.exec(archives[0])?.[1]
if (!version || archives.length !== 1)
  throw Error('Expected one versioned Logic archive in vendor/logic')
const path = 'logic/' + archives[0]
const bytes = readFileSync('vendor/' + path)
const hash = (algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding)
pkg.dependencies['@mors-rp/logic'] = version
lock.packages[''].dependencies['@mors-rp/logic'] = version
lock.packages['node_modules/@mors-rp/logic'] = {
  version,
  resolved: 'file:vendor/' + path,
  integrity: 'sha512-' + hash('sha512', 'base64'),
  license: 'Apache-2.0',
}
save('package.json', pkg)
save('package-lock.json', lock)
writeFileSync('vendor/logic/SHA256SUMS', hash('sha256', 'hex') + '  ' + path + '\n')
