// Exercise the published file lists and exports, with no sibling workspace links.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const destination = resolve('artifacts')
mkdirSync(destination, { recursive: true })
const test = mkdtempSync(join(tmpdir(), 'mors-install-'))
function npm(cwd, ...args) {
  return execFileSync('npm', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(test, 'cache') },
  }).trim()
}
try {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const logic = lock.packages['node_modules/@mors-rp/logic']
  const engine = npm('.', 'pack', '--silent', '--pack-destination', destination)
  const archives = [join(destination, engine)]
  // The pre-release checkout still bootstraps from its lockfile. Release CI
  // requires a registry lock and exercises a consumer installing only Engine.
  const local = logic.resolved.startsWith('file:')
  if (local) archives.unshift(resolve(logic.resolved.slice(5)))
  writeFileSync(
    join(test, 'package.json'),
    JSON.stringify({ name: 'mors-consumer', type: 'module', private: true }),
  )
  npm(
    test,
    'install',
    ...(local ? ['--offline'] : ['--registry=https://registry.npmjs.org/']),
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    ...archives,
  )
  const installed = JSON.parse(readFileSync(join(test, 'package-lock.json'), 'utf8')).packages[
    'node_modules/@mors-rp/logic'
  ]
  if (installed.version !== logic.version || installed.integrity !== logic.integrity)
    throw Error('Installed Logic differs from the tested lockfile')
  const example = readFileSync('README.md', 'utf8').split('```js\n')[1].split('```')[0]
  writeFileSync(join(test, 'example.mjs'), example)
  writeFileSync(
    join(test, 'consumer.ts'),
    `
 import {init,loadPreset,assemble,commit,type HistoryMessage} from '@mors-rp/engine'
 await init()
 const {preset}=loadPreset({})
 const history:HistoryMessage[]=[]
 if(preset){
   const turn=await assemble({preset,history,seed:42n})
   const result=await commit(turn,{text:'ok'})
   if(result.commit&&result.stored!==null)history.push({role:'assistant',id:'r',content:result.stored,commit:result.commit,activated:result.activated})
   preset.free()
 }
 `,
  )
  execFileSync(
    process.execPath,
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      'consumer.ts',
    ],
    { cwd: test, stdio: 'inherit' },
  )
  writeFileSync(
    join(test, 'smoke.mjs'),
    `
 import {init,loadPreset,assemble,commit} from '@mors-rp/engine'
 import {openChat} from './example.mjs'
 import {readFileSync} from 'node:fs'
 import assert from 'node:assert/strict'
 await init()
 const {preset,ok}=loadPreset(readFileSync(process.argv[2],'utf8'))
 assert.ok(ok)
 const turn=await assemble({preset,seed:'42'})
 assert.match(turn.messages[0].content,/Pass 1/)
 const reply=await commit(turn,{text:'Hello. [LEVEL 5]'})
 assert.equal(reply.stored,'Hello.')
 assert.equal(reply.stateAfter.chat.level,5)
 preset.free()
 const app={history:[],zone:'UTC',report(){},countTokens:s=>s.length, generate:async()=> 'Hello. [LEVEL 5]',append:m=>app.history.push(m)}
 const chat=await openChat(app,readFileSync(process.argv[2],'utf8'),{format:'mors.lore',version:'0.1',book:{name:'Empty'},entries:[]})
 await chat.reply()
 assert.equal(app.history[0].content,'Hello.')
 assert.equal(app.history[0].commit.captures[0].value,5)
 chat.dispose()
 `,
  )
  execFileSync(process.execPath, ['smoke.mjs', resolve('vendor/mors/tests/preset/presets/lock.json')], {
    cwd: test,
    stdio: 'inherit',
  })
  console.log('Isolated install, WASM, regex worker and state passed', archives)
} finally {
  rmSync(test, { recursive: true, force: true })
}
