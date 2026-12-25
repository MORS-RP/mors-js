import Ajv from 'ajv/dist/2020.js'
import standalone from 'ajv/dist/standalone/index.js'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import common from '@unicode/unicode-16.0.0/Case_Folding/C/symbols.js'
import full from '@unicode/unicode-16.0.0/Case_Folding/F/symbols.js'
const ajv = new Ajv({
  strict: false,
  ownProperties: true,
  allErrors: true,
  code: { source: true, esm: true },
})
const validators = {}
for (const kind of ['preset', 'lore']) {
  const schema = JSON.parse(readFileSync('vendor/mors/schemas/' + kind + '/0.1/schema.json'))
  ajv.addSchema(schema)
  validators[kind + 'Schema'] = schema.$id
}
const code =
  standalone(ajv, validators) +
  '\nexport const folding = new Map(' +
  JSON.stringify([...common, ...full]) +
  ');'
await build({
  stdin: { contents: code, resolveDir: process.cwd() },
  bundle: true,
  format: 'esm',
  minify: true,
  outfile: 'src/validators.js',
})
