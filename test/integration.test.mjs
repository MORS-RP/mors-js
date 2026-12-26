import { test } from 'node:test'
import { displayFragment } from '../dist/display.js'
import { card, unsafe } from './display-fixtures.mjs'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  init,
  stateStep,
  loadPreset,
  loadLorebooks,
  activate,
  assemble,
  commit,
  manual,
  reprocess,
  processMessage,
  displayMessage,
} from '../dist/index.js'
import { Scope, compile } from '@mors-rp/logic'
import { checkTrace } from './check-trace.mjs'
await init()
const lore = { id: 'world', source: { from: 'lore', anchor: 'after_character' } }
const history = { id: 'log', source: { from: 'history' } }
const variables = [{ name: 'score', scope: 'chat', type: 'number', default: 1 }]
const captures = [
  { id: 'win', pattern: '\\[win (\\d+)\\]', ops: [{ op: 'add', var: 'chat.score', value: '$1' }] },
]
const counter = {
  id: 'inc',
  content:
    "{{#set chat.score=chat.score+1}}{{chat.score}} {{pick(['a','b'],'k')}} {{pick(['a','b'],'k')}}",
}
function fixture(extra = {}) {
  const result = loadPreset({
    format: 'mors.preset',
    version: '0.1',
    name: 'Test',
    id: 'local',
    blocks: [counter, lore, history],
    variables,
    captures,
    ...extra,
  })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  return result.preset
}
async function run(input, reply) {
  const turn = await assemble(input)
  if (input.trace) checkTrace(turn.trace, input)
  const result = await commit(turn, reply)
  if (input.trace) checkTrace(result.trace, input)
  return { turn, ...result }
}
test('S0 isolates even same-template writes and matches without changing state', async () => {
  const preset = fixture({ requires: { state: 'S2' } })
  const done = await run({ preset, stateLevel: 'S0', trace: true, seed: '0' }, { text: 'Okay [win 7]' })
  assert.equal(done.turn.messages[0].content[0], '1')
  assert.equal(done.turn.assembly.draws.length, 2)
  assert.equal(done.stored, 'Okay')
  assert.deepEqual(done.stateAfter, { chat: { score: 1 }, picks: {} })
  assert.deepEqual(done.commit, { template: [], picks: {}, captures: [] })
  assert.deepEqual(
    done.turn.diagnostics.map((d) => d.code),
    ['state.level', 'state.unsupported'],
  )
  assert.equal(done.diagnostics[0].code, 'state.unsupported')
  preset.free()
})
test('S1, S2, selected swipes, forks, hidden history, manual changes and reprocessing', async () => {
  const preset = fixture(),
    before = { chat: { score: 1 }, picks: {} }
  const change = manual(preset, before, [{ op: 'add', var: 'chat.score', value: 4 }])
  assert.equal(before.chat.score, 1)
  const swipes = [
    {
      content: 'Edited [win 5]',
      commit: {
        template: [{ op: 'set', var: 'chat.score', value: 3 }],
        captures: [{ capture: 'win', ops: [{ op: 'add', var: 'chat.score', value: 1 }] }],
      },
      manual: [change.manual],
    },
    { content: 'Other' },
  ]
  const message = { role: 'assistant', id: 'a', swipes, active: 0, hidden: true }
  const input = { preset, history: [message], trace: { includeText: true } }
  const updated = await reprocess(input, 'a')
  assert.equal(updated.stored, swipes[0].content)
  assert.deepEqual(updated.commit.captures, [
    { capture: 'win', ops: [{ op: 'add', var: 'chat.score', value: 5 }] },
  ])
  swipes[0].commit = updated.commit
  for (const stateLevel of ['S1', 'S2']) {
    const done = await run({ ...input, stateLevel }, { text: 'OK [win 2]' })
    assert.equal(done.turn.snapshot.chat.score, 12)
    assert.equal(done.stateAfter.chat.score, 15)
    assert.equal(done.turn.assembly.draws.length, 1)
    assert.equal(done.turn.messages.length, 1)
  }
  message.active = 1
  const branch = await run(input, { text: 'Other' })
  assert.equal(branch.turn.snapshot.chat.score, 1)
  const replacement = await run({ ...input, gen: { type: 'swipe', target: 'a' } }, { text: 'New' })
  assert.equal(replacement.turn.snapshot.chat.score, 1)
  preset.free()
})
test('starts_reply and provider-specific delivery, canonical stays intact', async () => {
  const preset = fixture({
    blocks: [
      lore,
      { id: 'main', content: 'One' },
      { id: 'other', content: 'Two' },
      history,
      { id: 'open', role: 'assistant', content: '[win', starts_reply: true },
    ],
  })
  const input = {
    preset,
    model: { prefill: true },
    history: [{ id: 'u', role: 'user', content: 'Go' }],
    trace: { includeText: true },
  }
  for (const includesPrefill of [true, false]) {
    const done = await run(input, {
      includesPrefill,
      text: (includesPrefill ? '[win' : '') + ' 4] Done',
    })
    assert.equal(done.stateAfter.chat.score, 5)
    assert.equal(done.stored, 'Done')
    assert.equal(done.turn.toChatMessages({ api: 'anthropic' }).system, 'One\nTwo')
    assert.equal(done.turn.toChatMessages({ api: 'openai', mergeSystem: true }).messages.length, 3)
    assert.equal(done.turn.messages.length, 4)
  }
  const unsupported = await run({ ...input, model: { prefill: false } }, { text: ' 4] Done' })
  assert.equal(unsupported.stored, ' 4] Done')
  assert.equal(unsupported.turn.toChatMessages({ api: 'openai' }).messages.length, 3)
  assert.equal(unsupported.turn.diagnostics.at(-1).code, 'assembly.prefill_unsupported')
  preset.free()
})
test('integrated Lore and HMAC protect text, book, computed keys, matches and stored values', async () => {
  const preset = fixture({
    blocks: [{ id: 'main', content: "{{global['secretKey']}} {{char}}" }, counter, lore, history],
  })
  const entries = [
    {
      id: 'lamp',
      content: 'Luminous Pearl',
      activation: { mode: 'triggered', triggers: [{ type: 'keyword', keys: ['Straße'] }] },
    },
    {
      id: 'depth',
      content: 'Watch',
      activation: { mode: 'always' },
      placement: { slot: 'at_depth', depth: 1 },
    },
    {
      id: 'lost',
      content: 'Hidden',
      activation: { mode: 'always' },
      placement: { slot: 'named', name: 'away' },
    },
  ]
  const books = loadLorebooks([
    {
      binding: 'book',
      kind: 'character',
      json: { format: 'mors.lore', version: '0.1', book: { name: 'Pearl ledger' }, entries },
    },
  ])
  assert.equal(books.ok, true, JSON.stringify(books.diagnostics))
  const key = crypto.getRandomValues(new Uint8Array(32))
  const input = {
    preset,
    books,
    card: { name: 'Aleks' },
    global: { secretKey: 'key value' },
    history: [{ id: 'm1', role: 'user', content: 'STRASSE' }],
    seed: () => 42n,
    trace: { mode: 'replayed', key },
  }
  await assert.rejects(assemble({ ...input, trace: { key: key.subarray(1) } }), /at least 32/)
  const done = await run(input, { text: 'Private [win 4]' })
  assert.equal(done.turn.messages.at(-3).content, 'Luminous Pearl')
  assert.equal(done.trace.turns[0].deliveries.length, 2)
  assert.equal(done.activated.length, 3)
  const data = JSON.stringify(done.trace)
  for (const s of [
    'Luminous',
    'Private',
    'STRASSE',
    'Straße',
    'Pearl ledger',
    'secretKey',
    'key value',
    'Aleks',
  ])
    assert(!data.includes(s), s)
  assert.equal(
    done.trace.turns[0].commit.stored.$redacted.digest,
    'hmac-sha256:' + createHmac('sha256', key).update('Private').digest('hex'),
  )
  assert.equal(
    done.trace.run.redaction.key_id,
    createHmac('sha256', key).update('mors.trace.key_id').digest('hex').slice(0, 16),
  )
  assert.equal(done.trace.turns[0].assembly.reads[0].path, 'global[?]')
  preset.free()
})
test('timeouts interrupt matching, roll back captures, leave the worker reusable', async () => {
  const preset = fixture({
    captures: [{ ...captures[0], pattern: '(a|aa)*c' }],
    transforms: [
      {
        id: 'slow',
        profile: 'native',
        find: '(a+)+b',
        inputs: ['assistant'],
        effects: ['stored'],
        replace: 'x',
      },
    ],
  })
  const text = 'a'.repeat(150)
  const result = await run({ preset, trace: true, timeoutMs: 10 }, { text })
  assert.equal(result.stored, text)
  assert.equal(result.commit.capture_errors[0].reason, 'timeout')
  assert.equal(result.diagnostics[1].code, 'transform.timeout')
  const message = await processMessage({ preset }, { role: 'assistant', content: 'ab' })
  assert.equal(message.stored, 'x')
  preset.free()
})
test('display allows inert formatting and suppresses active markup', async () => {
  const preset = fixture()
  const d = await run(
    { preset },
    {
      text: '<b>fine</b><a href="javascript:alert(1)">x</a><script>alert(1)</script><div onclick="evil()">X</div>',
    },
  )
  assert.equal(d.display, '<b>fine</b><a>x</a><div>X</div>')
  assert.equal(d.trace, undefined)
  preset.free()
})
test('manual JSON Patch handles all six operations and treats object keys as data', () => {
  const preset = fixture({ variables: [...variables, { scope: 'chat', name: 'doc', type: 'map' }] })
  const before = { chat: { doc: { arr: [1, 2], a: {} } }, picks: {} }
  const ops = [
    { op: 'test', path: '/arr/1', value: 2 },
    { op: 'move', from: '/arr/0', path: '/arr/-' },
    { op: 'copy', from: '/arr', path: '/a/b' },
    { op: 'replace', path: '/a/b/0', value: 8 },
    { op: 'remove', path: '/arr/0' },
    { op: 'add', path: '/__proto__', value: { polluted: true } },
  ]
  const result = manual(preset, before, [{ op: 'patch', var: 'chat.doc', value: ops }])
  assert.deepEqual(result.state.chat.doc.arr, [1])
  assert.deepEqual(result.state.chat.doc.a.b, [8, 1])
  assert.equal({}.polluted, undefined)
  assert.throws(() =>
    manual(preset, before, [
      { op: 'patch', var: 'chat.doc', value: [...ops, { op: 'test', path: '/arr/0', value: '1' }] },
    ]),
  )
  assert.deepEqual(before.chat.doc.arr, [1, 2])
  preset.free()
})
test('custom host, one item rollback, staged writes, no leaked counters across scopes', () => {
  const policy = {
    read: ['room'],
    write: { room: { strict: true, staged: true, types: { score: 'number' } } },
    random: true,
  }
  const item = compile("{{#set room.score=1}}{{pick([1], 'p')}}{{random(2)}}", { policy })
  const scope = new Scope({ draws: 9999, roots: { room: { score: 0 } } })
  const e = scope.run(item)
  assert.equal(e.limit, 'draws')
  assert.equal(scope.state.draws, 10000)
  assert.deepEqual(scope.state.picks, {})
  assert.equal(scope.state.roots.room.score, 0)
  const fresh = new Scope()
  assert.equal(fresh.run(item).output, '12')
  assert.deepEqual(fresh.state.picks, { p: 1 })
  scope.free()
  fresh.free()
  item.free()
})
test('quiet, impersonation, failed, and stopped discard effects, preview omits commit', async () => {
  const preset = fixture()
  for (const type of ['quiet', 'impersonate', 'normal']) {
    const done = await run({ preset, gen: { type }, trace: true }, { text: '[win 4]', status: 'failed' })
    assert.equal(done.commit, null)
    assert.equal(done.stored, null)
    assert.equal(done.stateAfter.chat.score, 1)
  }
  const view = await run({ preset, trace: { mode: 'preview' } }, { text: 'preview' })
  assert(!view.trace.turns[0].commit)
  preset.free()
})
test('private action traces redact edits, manual values and reprocessing', async () => {
  const preset = fixture()
  const message = { role: 'assistant', id: 'a', content: 'Secret [win 7]' }
  const input = { preset, history: [message] }
  const update = await reprocess(input, 'a')
  message.commit = update.commit
  const change = manual(
    preset,
    { chat: { score: 8 }, picks: {} },
    [{ op: 'set', var: 'chat.score', value: 9 }],
    'a',
  )
  message.manual = [change.manual]
  const edit = await processMessage(input, { ...message, content: 'Secret edit' }, true)
  message.content = edit.stored
  const sent = await processMessage(input, { id: 'u', role: 'user', content: 'Secret request' })
  const done = await run(
    {
      ...input,
      history: [message, { id: 'u', role: 'user', content: sent.stored }],
      trace: { events: [update.event, change.event, edit.event, sent.event] },
    },
    { text: 'Later' },
  )
  assert.equal(done.trace.events.length, 4)
  assert(!JSON.stringify(done.trace).includes('Secret'))
  assert.equal(done.turn.snapshot.chat.score, 9)
  preset.free()
})
test('recursion attributes a regex hit to the matching entry and isolates malformed siblings', async () => {
  const entries = [
    { id: 'a', content: 'Pond', activation: { mode: 'always' } },
    { id: 'b', content: 'Lantern', activation: { mode: 'always' } },
    {
      id: 'c',
      content: 'Awake',
      activation: { mode: 'triggered', triggers: [{ type: 'regex', pattern: 'Lantern' }] },
    },
    { id: 'bad', content: 'Broken', activation: { mode: 'always', scan: { sources: null } } },
    null,
  ]
  const books = loadLorebooks([
    {
      binding: 'x',
      kind: 'global',
      json: { format: 'mors.lore', version: '0.1', book: { name: 'Night' }, entries },
    },
  ])
  assert.equal(books.ok, false)
  assert.ok(books.diagnostics.some((d) => d.data?.index === 4))
  const result = await activate(books, { seed: '0' })
  assert.deepEqual(result.decisions.find((d) => d.entry === 'x/c').woken_by, ['x/b'])
  assert.deepEqual(result.activated, ['x/a', 'x/b', 'x/c'])
})
test('displaying history uses message state and leaves stored text untouched', async () => {
  const preset = fixture({
    transforms: [
      { id: 'store', find: 'note', replace: 'stored twice', inputs: ['assistant'], effects: ['stored'] },
      {
        id: 'show',
        find: 'note',
        replace: '{{chat.score}}',
        depth: { min: 1 },
        inputs: ['assistant', 'reasoning'],
        effects: ['display'],
      },
    ],
  })
  const history = [
    {
      id: 'one',
      role: 'assistant',
      content: 'note',
      reasoning: 'note',
      commit: { captures: [{ capture: 'win', ops: [{ op: 'add', var: 'chat.score', value: 1 }] }] },
    },
    {
      id: 'two',
      role: 'assistant',
      content: 'note',
      manual: [{ ops: [{ op: 'add', var: 'chat.score', value: 2 }] }],
    },
  ]
  const input = { preset, history }
  const first = await displayMessage(input, 'one')
  assert.equal(first.display, '2')
  assert.equal(first.reasoning, '2')
  assert.equal((await displayMessage({ ...input, stateLevel: 'S1' }, 'one')).display, '4')
  assert.equal((await displayMessage(input, 'two')).display, 'note')
  assert.equal(history[0].content, 'note')
  preset.free()
})

test('State round trip keeps swipe-local folds, locks and the inactive alternative', async () => {
  const preset = fixture()
  let chat = { preset: preset.json }
  const events = []
  async function step(action) {
    const previous = JSON.stringify(chat)
    const result = await stateStep(chat, action)
    assert.equal(JSON.stringify(chat), previous)
    chat = result.chat
    if (result.event) events.push(result.event)
    return result
  }
  await step({ kind: 'send', id: 'u', text: 'Question' })
  await step({ kind: 'reply', id: 'a', text: 'One [win 1]' })
  await step({ kind: 'reply', type: 'swipe', target: 'a', text: 'Two [win 2]' })
  await step({ kind: 'send', id: 'mid', text: 'Extra' })
  await step({
    kind: 'manual',
    ops: [
      { op: 'add', var: 'chat.score', value: 4 },
      { op: 'lock', var: 'chat.score' },
    ],
  })
  await step({ kind: 'reply', id: 'b', text: 'Continue [win 9]' })
  const deleted = await step({ kind: 'delete', ids: ['mid'] })
  assert.equal(deleted.state.chat.score, 7)
  assert.deepEqual(deleted.state.locked, ['chat.score'])
  assert.equal(chat.history[1].swipes[1].manual[0].ops[0].value, 7)
  const other = await step({ kind: 'select_swipe', target: 'a', swipe: 0 })
  assert.equal(other.state.chat.score, 11)
  await step({ kind: 'select_swipe', target: 'a', swipe: 1 })
  const doc = (await step({ kind: 'export' })).export
  assert.equal(doc.log.messages[1].swipes.length, 2)
  const bare = structuredClone(chat.history)
  for (const m of bare)
    for (const s of m.swipes ?? [m]) {
      delete s.commit
      delete s.manual
    }
  chat = { preset: preset.json, history: bare }
  const restored = await step({ kind: 'import', document: doc })
  assert.equal(restored.event.result, 'log')
  assert.deepEqual(restored.state, deleted.state)
  assert.deepEqual((await step({ kind: 'export' })).export, doc)
  await run(
    { preset, history: chat.history, start: chat.start, trace: { events } },
    { text: 'Again [win 3]' },
  )
  preset.free()
})
test('State events and bracket keys are safe in private traces', async () => {
  const preset = fixture({
    variables: [{ name: 'debts', scope: 'chat', type: 'map', keys: 'lower', default: {} }],
    blocks: [history, lore],
    captures: ['reply', 'user', 'greeting'].map((source, i) => ({
      id: 'c' + i,
      source,
      pattern: '\\[owe (\\w+)\\]',
      ops: [{ op: 'set', var: 'chat.debts[$1]', value: '$1' }],
    })),
  })
  const events = []
  let chat = {
    preset: preset.json,
    card: { mors_state: { greetings: { 0: [{ var: 'chat.debts', value: { initial: 'Private' } }] } } },
  }
  for (const action of [
    { kind: 'greeting', id: 'g', text: '[owe Private]', card_greeting: 0 },
    { kind: 'send', id: 'u', text: 'Hi [owe Private]' },
    { kind: 'edit', target: 'u', text: '[owe Private]' },
    { kind: 'reprocess', target: 'u' },
    { kind: 'rebuild' },
    { kind: 'manual', ops: [{ op: 'lock', var: 'chat.debts' }] },
  ]) {
    const result = await stateStep(chat, action)
    chat = result.chat
    events.push(result.event)
  }
  const done = await run(
    { preset, history: chat.history, start: chat.start, trace: { events } },
    { text: 'Later [owe Private]' },
  )
  assert.equal(done.commit.captures[0].ops[0].var, 'chat.debts["Private"]')
  assert.equal(done.trace.turns[0].commit.commit.captures[0].ops[0].var, 'chat.debts[?]')
  assert(!JSON.stringify(done.trace).toLowerCase().includes('private'))
  assert.equal(done.trace.turns[0].commit.diagnostics[0].data.var, 'chat.debts[?]')
  preset.free()
})
test('Lore conditions see the snapshot while content sees conformed effects and template writes', async () => {
  const preset = fixture({
    variables: [],
    uses: [{ namespace: 'pier' }],
    captures: [],
    blocks: [
      {
        id: 'see',
        when: 'state.pier.tide == 1',
        content: '{{state.pier.tide}} {{#set state.pier.tide = 10}}{{state.pier.tide}}',
      },
      lore,
      history,
    ],
  })
  const json = {
    format: 'mors.lore',
    version: '0.2',
    book: {
      name: 'Dock',
      state: {
        namespace: 'pier',
        variables: [{ name: 'tide', type: 'number', default: 1, max_step: 2, writers: ['preset'] }],
      },
    },
    entries: [
      {
        id: 'raise',
        content: 'High water',
        activation: { mode: 'always', when: "activations('raise') == 0" },
        effects: [{ op: 'add', var: 'state.pier.tide', value: 1 }],
      },
    ],
  }
  const books = loadLorebooks([{ kind: 'chat', binding: 'water', json }])
  assert(books.ok, JSON.stringify(books.diagnostics))
  const first = await run({ books, preset, trace: { includeText: true } }, { text: 'Here' })
  assert.equal(first.turn.messages[0].content, '2 3')
  assert.equal(first.commit.template[0].value, 10)
  assert.equal(first.stateAfter.namespaces.pier.tide, 3)
  const m = {
    id: 'a',
    role: 'assistant',
    content: 'Here',
    activated: first.activated,
    commit: first.commit,
  }
  const next = await run({ books, preset, history: [m], trace: true }, { text: 'Again' })
  assert.deepEqual(next.activated, [])
  assert(next.trace.producer.records.includes('lore'))
  assert.equal(next.trace.turns[0].entries[0].reason, 'state_condition')
  assert.equal(next.trace.extensions, undefined)
  preset.free()
})

test('display preserves CSS, Markdown, HTML, SVG casing and unknown model text', () => {
  const canonical = card
    .replace('<details open>', '<details open="">')
    .replace('x1="0"\ny1=', 'x1="0" y1=')
  assert.equal(displayFragment(card), canonical)
  const css = '<style>\r\n.a > .b { content: "a & b < c" }\r\n</style>'
  const text = '\n> quote & &#x2606;\r\n<Thinking val="abc">2 < 3</Thinking> and <unfinished'
  assert.equal(displayFragment(css + text), css + text.replaceAll('<', '&lt;'))
  const more =
    '<article lang="en" data-index="1"><h3>Title</h3><hr><table><tr><td colspan="2">A</td></tr></table></article>' +
    '<svg><filter id="f"><feGaussianBlur stdDeviation="3"/><feDropShadow dx="1"/></filter><use xlink:href="#g" filter="url(#f)"/></svg>'
  assert.equal(displayFragment(more), more)
})

test('display rebuilds decoded attributes, limits URL schemes and keeps SVG links local', () => {
  const pairs = [
    [
      '<DIV CLASS=x title=\'a &amp; "b" <c>\' onclick=x data-a="y" aria-label="ok">',
      '<div class="x" title="a &amp; &quot;b&quot; &lt;c&gt;" data-a="y" aria-label="ok">',
    ],
    ['<img src="data:image/png;base64,abc" alt=t>', '<img src="data:image/png;base64,abc" alt="t">'],
    ['<img src="data:text/html,test"><a href="data:image/gif,x">', '<img><a>'],
    [
      '<svg><use href=" #g "/><a xlink:href="/x"><text>OK</text></a></svg>',
      '<svg><use href="#g"/><a><text>OK</text></a></svg>',
    ],
    ['<a href="java&#x09;script&colon;alert(1)">x</a><img src="file:///x">', '<a>x</a><img>'],
    [
      '<a href="ht&#116;ps://example.com/a?x=1&amp;y=2">',
      '<a href="https://example.com/a?x=1&amp;y=2">',
    ],
    [
      '<a href="mailto:test@example.org"><img src="../p.png">',
      '<a href="mailto:test@example.org"><img src="../p.png">',
    ],
    [
      '<a href="http://example.org"><a href="#here"><a href="/abc">',
      '<a href="http://example.org"><a href="#here"><a href="/abc">',
    ],
  ]
  for (const [source, expected] of pairs) {
    assert.equal(displayFragment(source), expected)
    assert.equal(displayFragment(expected), expected)
  }
})

test('display removes embedded content, comments and controls while retaining labels and button text', () => {
  for (const name of 'iframe frameset object noembed noframes noscript template textarea select script'.split(
    ' ',
  ))
    assert.equal(displayFragment('A<' + name + '><b>hidden</b></' + name + '>B'), 'AB')
  assert.equal(
    displayFragment('<svg><foreignObject><p>hidden</p></foreignObject><circle/></svg>'),
    '<svg><circle/></svg>',
  )
  assert.equal(
    displayFragment(
      '<form><fieldset><label>Keep<input></label><option> this</option><button> text</button></fieldset></form>',
    ),
    'Keep this text',
  )
  assert.equal(displayFragment('A<!--gone--><base><meta><link><frame><embed>B'), 'AB')
  assert.equal(
    displayFragment('<svg><set/><animate/><animateTransform/><animateMotion/></svg>'),
    '<svg></svg>',
  )
  for (const sample of [
    card,
    ...unsafe,
    unsafe.join('\n'),
    '<style>p > b {}</style><b title="&#13;">x</b>',
    '<style>.x { color: red }',
    '<style>a > b { color: red } </style ',
    '<style>p {}</style unfinished="',
  ]) {
    const clean = displayFragment(sample)
    assert.doesNotMatch(
      clean,
      /<(?:script|iframe|object|embed|form|input|foreignObject|noscript|set|link|base|meta)\b/i,
    )
    assert.doesNotMatch(clean, /<[^>]+\s(?:on[a-z]+=|(?:xlink:)?href="javascript:)/i)
    assert.equal(displayFragment(clean), clean)
  }
})

test('reply, reasoning, history, edits and full traces use the same cleaned display', async () => {
  const preset = fixture({
    transforms: [
      {
        id: 'card',
        find: 'note',
        replace: '<details onclick="x"><summary>Hi</summary>note</details><script>x</script>',
        inputs: ['assistant', 'reasoning'],
        effects: ['display'],
      },
    ],
  })
  const expected = '<details><summary>Hi</summary>note</details>'
  const d = await run({ preset, trace: { includeText: true } }, { text: 'note', reasoning: 'note' })
  assert.equal(d.display, expected)
  assert.equal(d.reasoning.display, expected)
  assert.equal(d.stored, 'note')
  assert.equal(d.reasoning.stored, 'note')
  assert.equal(d.trace.turns[0].commit.display, expected)
  assert.equal(d.trace.turns[0].commit.reasoning.display, expected)
  const message = { id: 'a', role: 'assistant', content: 'note', reasoning: 'note', commit: d.commit }
  const input = { preset, history: [message] }
  const shown = await displayMessage(input, 'a')
  assert.equal(shown.display, expected)
  assert.equal(shown.reasoning, expected)
  assert.equal((await processMessage(input, message, true)).display, expected)
  preset.free()
})

test('only five card fields trim before substitution, persona, depth, examples and lore keep whitespace', async () => {
  const preset = fixture({
    blocks: [
      {
        id: 'fields',
        content:
          '[{{card.description}}|{{card.personality}}|{{card.scenario}}|{{card.system_prompt}}|{{card.post_history}}|{{persona.description}}]',
      },
      { id: 'fallback', override: 'card.system_prompt', content: 'Keep' },
      { id: 'samples', source: { from: 'examples' } },
      { ...lore, content: '[{{source}}]' },
      history,
    ],
  })
  const card = {
    name: ' Iris ',
    description: '\uFEFF {{char}} \t',
    personality: ' calm\n',
    scenario: '  {{user}}  ',
    system_prompt: ' \t ',
    post_history_instructions: '  reply  ',
    depth_prompt: { depth: 0, prompt: '\n{{char}}!  ' },
    examples: [[{ role: 'user', content: '  {{user}}?  ' }]],
  }
  const done = await run(
    {
      preset,
      card,
      persona: { name: 'Jo', description: ' {{user}} sailor\u00a0' },
      lore: { anchors: { after_character: [{ binding: 'b', id: 'x', content: '  Port  ' }] } },
      trace: { includeText: true },
    },
    { text: 'OK' },
  )
  assert.deepEqual(
    done.turn.messages.map((m) => m.content),
    ['[ Iris |calm|Jo||reply| Jo sailor\u00a0]', 'Keep', '  Jo?  ', '[  Port  ]', '\n Iris !  '],
  )
  for (const [prompt, expected] of [
    ['', undefined],
    [' \t\n', ' \t\n'],
    ['  a  ', '  a  '],
  ]) {
    const turn = await assemble({ preset, card: { depth_prompt: { depth: 0, prompt } } })
    const depth = turn.assembly.messages.find((m) => m.origin.depth_prompt)
    assert.equal(depth?.content, expected)
  }
  preset.free()
})

test('one-message prefill uses a blank line and preserves canonical message boundaries', async () => {
  const preset = fixture({
    blocks: [lore, history, { id: 'prefix', role: 'assistant', content: 'Listen' }],
  })
  const input = { preset, model: { prefill: true }, trace: { includeText: true } }
  const continued = await run(
    { ...input, gen: { type: 'continue' }, history: [{ id: 'a', role: 'assistant', content: 'Tide' }] },
    { text: ' rises' },
  )
  assert.equal(continued.turn.prefill, 'Listen\n\nTide')
  assert.deepEqual(
    continued.turn.prefillMessages.map((m) => m.content),
    ['Listen', 'Tide'],
  )
  assert.equal(continued.stored, 'Tide rises')
  const echoed = await run(
    { ...input, history: [{ id: 'a', role: 'assistant', content: 'First' }] },
    { text: 'First\n\nListenEcho', includesPrefill: true },
  )
  assert.equal(echoed.stored, 'Echo')
  preset.free()
})

test('mixed ranks include explicit positions, recompute after exclusions and govern State ownership', async () => {
  const preset = fixture({ blocks: [lore, history] })
  function book(binding, kind, rank) {
    return {
      binding,
      kind,
      rank,
      json: {
        format: 'mors.lore',
        version: '0.2',
        book: { name: binding },
        entries: [{ id: 'dock', content: binding, activation: { mode: 'always' } }],
      },
    }
  }
  const bindings = [
    book('alpha', 'global'),
    book('zeta', 'persona', 2),
    book('chat', 'chat'),
    book('beta', 'global'),
  ]
  const books = loadLorebooks(bindings)
  assert(books.ok, JSON.stringify(books.diagnostics))
  assert.deepEqual(
    books.books.map((b) => b.rank),
    [2, 2, 0, 3],
  )
  const input = { preset, books, trace: { mode: 'replayed', includeText: true } }
  const full = await run(input, { text: 'OK' })
  assert.deepEqual(full.activated, ['chat/dock', 'alpha/dock', 'zeta/dock', 'beta/dock'])
  const fewer = await run({ ...input, loreSettings: { lore: { exclude: ['chat'] } } }, { text: 'OK' })
  assert.deepEqual(
    fewer.trace.run.books.map((b) => b.settings.rank),
    [1, 2, 2],
  )
  assert.deepEqual(fewer.activated, ['alpha/dock', 'beta/dock', 'zeta/dock'])
  assert.deepEqual(
    books.books.map((b) => b.rank),
    [2, 2, 0, 3],
  )
  for (const b of bindings.slice(0, 2))
    b.json.book.state = {
      namespace: 'port',
      variables: [{ name: 'owner', type: 'text', default: b.binding }],
    }
  const head = await stateStep({ preset: preset.json, books: bindings }, { kind: 'head' })
  assert.equal(head.state.namespaces.port.owner, 'alpha')
  preset.free()
})

test('a nested expanded key collision rolls back all matches, a plain delete fails independently', async () => {
  const preset = fixture({
    blocks: [lore, history],
    variables: [
      ...variables,
      { name: 'box', scope: 'chat', type: 'map', default: {} },
      { name: 'counts', scope: 'chat', type: 'map', values: { type: 'number' }, default: {} },
    ],
    captures: [
      {
        id: 'pair',
        pattern: '(\\w+)=(\\w+)',
        matches: 'all',
        ops: [
          { op: 'add', var: 'chat.score', value: 10 },
          { op: 'set', var: 'chat.box', value: { nested: [{ $1: 'one', $2: 'two' }] } },
        ],
      },
      {
        id: 'typed',
        pattern: 'count:(\\w+)',
        ops: [{ op: 'set', var: 'chat.counts', value: { $1: 'invalid', same: '2' } }],
      },
      { id: 'erase', pattern: 'erase', ops: [{ op: 'delete', var: 'chat.score', value: 'x' }] },
      ...captures,
    ],
  })
  const input = { preset, trace: { includeText: true } }
  const good = await run(input, { text: 'left=right' })
  assert.deepEqual(good.stateAfter.chat.box.nested[0], { left: 'one', right: 'two' })
  const typed = await run(input, { text: 'count:same' })
  assert.equal(typed.diagnostics.find((d) => d.code === 'capture.error').data.reason, 'key_collision')
  const done = await run(input, { text: 'a=b c=c erase [win 2]' })
  assert.deepEqual(
    done.diagnostics.filter((d) => d.code === 'capture.error').map((d) => d.data.reason),
    ['key_collision', 'not_keyed'],
  )
  assert.deepEqual(
    done.commit.captures.map((c) => c.capture),
    ['win'],
  )
  assert.deepEqual(done.stateAfter.chat, { score: 3, box: {}, counts: {} })
  assert.equal(done.stored, 'a=b c=c erase')
  preset.free()
})

test('Trace keeps both eligibility stops, anchor roles and nullable lore limits in standard records', async () => {
  const preset = fixture({
    blocks: [
      { id: 'first', source: { from: 'lore', anchor: 'before_character' } },
      lore,
      { id: 'note', role: 'user', source: { from: 'author_note' } },
      history,
    ],
  })
  const entries = [
    { id: 'once', activation: { mode: 'always', timing: { max_activations: 1 } } },
    { id: 'closed', activation: { mode: 'always', when: 'false' } },
    { id: 'plain', placement: { slot: 'before_character' } },
    { id: 'depth', placement: { slot: 'at_depth', depth: 0, role: 'assistant' } },
    { id: 'top', placement: { slot: 'author_note_top' } },
  ].map((e) => ({ content: e.id, activation: { mode: 'always' }, ...e }))
  const books = loadLorebooks([
    {
      kind: 'chat',
      binding: 'port',
      json: { format: 'mors.lore', version: '0.2', book: { name: 'Port' }, entries },
    },
  ])
  assert(books.ok, JSON.stringify(books.diagnostics))
  const input = {
    preset,
    books,
    authorNote: 'Note',
    history: [{ id: 'a', role: 'assistant', content: 'Day', activated: ['port/once'] }],
    trace: { mode: 'replayed' },
  }
  const { trace } = await run(input, { text: 'OK' })
  assert(trace.producer.records.includes('lore'))
  assert.equal(trace.extensions, undefined)
  const [turn] = trace.turns
  assert.deepEqual(
    turn.entries.slice(0, 2).map((d) => d.reason),
    ['max_activations', 'state_condition'],
  )
  assert.deepEqual(trace.run.settings.budget, {})
  assert.equal(turn.budget.limit, null)
  assert.deepEqual(Object.fromEntries(turn.deliveries.map(({ at }) => [at.anchor, at.role])), {
    before_character: undefined,
    author_note_top: 'user',
    at_depth: 'assistant',
  })
  const limited = await run({ ...input, loreSettings: { budget: { tokens: 30 } } }, { text: 'OK' })
  assert.equal(limited.trace.turns[0].budget.limit, 30)
  preset.free()
})
