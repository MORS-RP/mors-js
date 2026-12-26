# @mors-rp/engine

[![@mors-rp/engine on npm](https://img.shields.io/npm/v/@mors-rp/engine?logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/@mors-rp/engine)
[![Monthly npm downloads](https://img.shields.io/npm/dm/@mors-rp/engine?color=007ec6)](https://www.npmjs.com/package/@mors-rp/engine)
[![CI on main](https://img.shields.io/github/actions/workflow/status/MORS-RP/mors-js/conformance.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/MORS-RP/mors-js/actions/workflows/conformance.yml)

An embeddable TypeScript / ESM engine for MORS Lore 0.1 and 0.2, Preset 0.1 revision 16, State 0.1 and Trace 0.3. The host supplies the active chat path, model access and storage. The engine builds canonical messages, evaluates model output, and returns the data the host needs to keep. Its one runtime dependency is [@mors-rp/logic](https://github.com/MORS-RP/mors-logic-rs/tree/main/logic), the Rust interpreter compiled to WebAssembly.

## Install

Install the engine in your app with

```sh
npm install @mors-rp/engine@0.2.1
```

npm installs `@mors-rp/logic@0.3.0` automatically. The packages export ESM and TypeScript declarations. Use a modern JS runtime with WebAssembly, module workers, Web Crypto, Intl and structuredClone. In the browser, serve the compiled modules with their relative paths intact, map `@mors-rp/logic` to its index module, and serve the WASM asset as `application/wasm`. With a bundler, ensure the WASM asset and `regex-worker.js` plus its imports are copied and the site's CSP permits them. `init(urlOrBytes)` can override the default binary location.

## A chat turn

Here `app.history` already contains the user's stored message. The host supplies the tokenizer and the model call. Compile once per preset and call `dispose` when no outstanding turn still uses it.

```js
import { init, loadPreset, loadLorebooks, assemble, commit } from '@mors-rp/engine'

export async function openChat(app, presetJson, loreJson) {
  await init()
  const { preset, diagnostics } = loadPreset(presetJson)
  const books = loadLorebooks([{ binding: 'world', kind: 'character', json: loreJson }])
  app.report([...diagnostics, ...books.diagnostics])
  if (!preset) throw Error('Preset refused')
  return {
    dispose: () => preset.free(),
    async reply() {
      const turn = await assemble({
        preset, books, history: app.history, selections: app.selections,
        persona: app.persona, card: app.card, model: app.model,
        stateLevel: 'S2', gen: { type: 'normal' },
        budget: { limitTokens: app.promptLimit, countTokens: app.countTokens },
        clock: () => ({ instant: new Date().toISOString(), zone: app.zone }),
      })
      app.report(turn.diagnostics)
      const request = turn.toChatMessages({ api: 'openai', mergeSystem: true })
      const text = await app.generate(request)
      const id = crypto.randomUUID()
      const done = await commit(turn, { id, text, status: 'completed' })
      app.report(done.diagnostics)
      if (done.commit) await app.append({
        id, role: 'assistant', content: done.stored, raw: done.raw,
        commit: done.commit, activated: done.activated,
      })
      return done.display
    },
  }
}
```

## Host contract

- `loadPreset` and `loadLorebooks` accept JSON values or JSON text. A schema refusal returns a null preset. Static errors can leave a usable preset with invalid items disabled. Inspect `ok` and `diagnostics` at load time. Use unique book bindings without a slash. Optional integer ranks override the default order of chat, persona, character and global books.
- `activate(books, input)` runs Lore separately. For integrated activation pass `books` and optional `loreSettings` to `assemble`. Manual activations use `binding/entry` strings. Retrieval evidence uses objects with `binding` and `entry`. A host with pre-activated content can supply `lore` instead. An empty author's note retains its slots. Omit the note or use null to leave it out.
- `assemble` and `commit` are asynchronous. Pass the original turn to `commit` and keep its inputs stable until it finishes. `seed` accepts a uint64 decimal or hexadecimal string, a bigint, or a zero-argument supplier. The default comes from Web Crypto. With no clock the time fields are null. The default cost is one unit per four Unicode code points, rounded up per message. A synchronous `countTokens(text, ref?)` should return a nonnegative integer. Supply a prompt limit after reserving response tokens.
- `turn.messages` preserves canonical order. `toChatMessages` returns `{ messages }` for OpenAI and puts system text in a separate `system` field for Anthropic. The preset's `delivery.merge_system_messages` is the default. Set `model.prefill` to match what the adapter will send. Unsupported prefills are dropped from the provider request with `assembly.prefill_unsupported`. If a response echoes the prefix, pass `includesPrefill: true`. For a continue, send only the new suffix to `commit`.
- Supply an oldest-first history with stable ids. Use `{ swipes, active }` in place of a single content record for alternative replies. Preserve `raw`, `commit`, `activated` and manual operations per swipe. Keep hidden messages on the path. Set `state` to the state **before** the supplied history. Feeding the state after the history back together with that same history would apply its operations twice.
- S2 is the default. Swipes, regeneration and continuation take an optional assistant `gen.target` id. Replace the correct record or append a swipe in the host. S0 ignores state changes. S1 provides chat state without a guarantee across edits or branches. A kept stopped response can have stored text and a null commit. Failed, quiet, impersonation and discarded turns contribute no commit.
- `displayMessage(input, id)` renders an existing message and its reasoning at the appropriate state and depth. It only runs display rules.
- `processMessage(input, message, edit?, depth?)` runs send or edit transforms. `manual(preset, state, ops, messageId?, swipe?)` returns a validated manual batch and the updated state. Attach the batch to the active swipe, or update the start state for empty history. `reprocess(input, id)` recomputes captures on stored text and returns a replacement commit. Each also returns an event for the next trace.
- Treat stored text as untrusted. Display output is a restricted formatting fragment. Apply the host's own rendering policy, especially if a Markdown or plugin pass follows. Never pass connection credentials as engine inputs.

## Display output

The engine sanitises reply and reasoning display fragments after the display transforms. Formatting, disclosure elements, inline SVG, HTML style blocks and inline CSS can survive. Unknown model tags stay visible as text. Store the original `stored` fields for history. Treat all display strings as untrusted when rendering them.

**Hosts control CSS isolation and resource loading.** The engine does not scope CSS selectors or filter CSS `url()` references or imports. Apply your own media and stylesheet policy and sanitise the final HTML after Markdown, plugins or other rewrites. The [display notes](NOTES.md#display-and-questions-for-the-preset-and-trace-editors) cover URL attributes, Trace and SillyTavern behavior.

## State 0.1 and migrating to Engine 0.2

In a chat host, persist the accepted message's `commit` with its active swipe. A successful capture now records `{ capture, binding?, ops }`. Check `capture_errors` for failures. Earlier Engine versions stored one flat list or a single error. The flat list does not identify capture boundaries. Preserve the original records and reconstruct them from raw replies and the original declarations where available. To carry only the current head, import a head-only snapshot. That cannot recover the history before the import.

`stateStep(chat, action)` takes JSON data and returns a new `chat`, the derived `state`, diagnostics and, where applicable, a trace `event` and the message's `commit` and `stored` text. Pass parsed preset JSON or its State declarations as `chat.preset`. A compiled preset carries WASM handles and belongs in `assemble` instead. Provide books as bindings with a `json` field. No file access, model calls or storage are performed by the transition.

```js
import { init, stateStep } from '@mors-rp/engine'

await init()
const preset = {
  id: 'ferry',
  variables: [{ scope: 'chat', name: 'coins', type: 'number', default: 3, min: 0 }],
}
const sent = await stateStep({ preset }, { kind: 'send', id: 'u1', text: 'Pay the toll.' })
const locked = await stateStep(sent.chat, {
  kind: 'manual',
  ops: [{ op: 'add', var: 'chat.coins', value: -1 }, { op: 'lock', var: 'chat.coins' }],
})
const saved = await stateStep(locked.chat, { kind: 'export' })
const restored = await stateStep(sent.chat, { kind: 'import', document: saved.export })
console.log(restored.state.chat.coins, restored.state.locked) // 2, ['chat.coins']
```

- `head` derives state. `send`, `greeting` and `reply` accept text in a State-only host. A reply can carry resolved template writes, picks, admitted Lore refs and external agent parts. Use `assemble`, `commit` and `processMessage` in a full preset host with transforms. Apply each result once. Save `processMessage`'s user commit on send.
- `select_swipe`, `edit`, `manual`, `delete`, `fork`, `reprocess`, `rebuild` and `bind` change the supplied path or documents. A middle deletion records a manual fold. A tail deletion rolls back. Reprocess uses stored text, rebuild prefers raw text. Supply the returned `start`, `history` and `versions` from `chat` to the next assembly. `cardSeeds(cards)` supplies start seeds in member order for a new chat.
- The default is S2 for the complete path provided by the caller. `stateLevel: { level: 'S2', window: 20 }` advertises a shorter guarantee. S1 does not guarantee rollback on earlier history edits. S0 matches and strips without persistent writes. S2 exports include the log, per-swipe SHA-256 hashes and owner versions. A mismatch on import uses the head as the start base and reports `state.import`. Exported snapshots contain **unredacted** story data.
- Standalone `activate` uses `stateLevel`, `preset`, `state` and `global` for State-aware Lore 0.2. Omitting `stateLevel` there simulates a host without State. The result includes `lore_part` and `staged`. Use `lore: { exclude, budget, entries }` for per-chat switches, or `loreSettings.lore` in `assemble`. With preactivated text supply `stateBooks` for declarations and effects alongside `lore`.
- State operations use the current owners, dependencies, writers and locks. Automatic operations share a message baseline. The commit stores the requested value, so earlier history edits can change the conformed result. Agent execution and conversion of MORS Chat files remain host responsibilities.


## Traces and privacy

Tracing is off by default. Use `trace: true` for length redaction, or `trace: { mode: 'recorded', key, events }` for HMAC-SHA256 with a secret random Uint8Array of at least 32 bytes. Keep the key outside the trace. Use the same key to compare two runs privately. The returned event objects and `turn.assembly` are **unredacted**. Export only the projected trace, and review it first. Identifiers, numbers, lengths and input fingerprints can still disclose information.

`turn.trace` covers assembly. `done.trace` covers the same generation through commit. Keep the latter when available. `mode: 'preview'` omits commit, even if the caller asks for a commit result. Use `'replayed'` when reconstructing a generation from supplied inputs. Text and book keys are independent opt-ins (`includeText`, `includeKeys`). For a schema refusal, call `await refusalTrace(json, diagnostics)`.

Trace 0.3 cannot encode the Lore 0.2 stops `state_condition` and `max_activations`. On affected turns the producer omits the optional Lore decision record and writes the stopped refs and exact reasons to `extensions["mors-rp.lore02"].stops`. The standard assembly and commit records still include the State data. Use `activate` for the full standalone decision list.

## Reproduce from source

Use Node 24 and npm. The lockfile pins Logic 0.3.0 from npm and records its SHA-512 integrity hash.

```sh
gh repo clone MORS-RP/mors-js
cd mors-js
npm ci
npm run build
node test/runtime.mjs
npm test
npm run test:packages
npx playwright install chromium
npm run browser
```

The packaging test packs Engine under `artifacts` and runs the TypeScript consumer and the chat example in an isolated app. The app installs the Engine archive and resolves Logic from npm. The test compares the installed Logic version and integrity hash with the lockfile. Set `CHROMIUM_PATH` to use an existing browser. See [NOTES](NOTES.md) for measurements and interpretation choices and the [Logic repository](https://github.com/MORS-RP/mors-logic-rs) for native builds and tests.

## Conformance

Engine 0.2.1 targets [preview-2026-12](https://github.com/MORS-RP/mors/tree/63ad5bfc96ba04e96fca51baa3890043b6817783). The [active pin](vendor/MORS_COMMIT) and SHA-256 manifest identify the inputs. All 775 WASM Logic rows, 135 Preset cases, 83 portable Lore 0.1 cases, 16 Lore 0.2 cases, 81 State cases and 16 roll vectors passed. Ten native Lore snapshots for other engines are informative. The runner checked 345 generated Trace 0.3 documents with the pinned schema and local §7 invariants. See [the report](NOTES.md) for choices, draft gaps and bundle measurements.

## Release process

After CI passes on the release commit, push an `engine-v<version>` tag that matches the version in `package.json`. The [npm workflow](.github/workflows/npm.yml) skips versions already on npm, verifies the registry dependency, runs the full suite and stages the tested archive with provenance. The repository must be public and the `NPM_TOKEN` secret must have granular “Read and write (stage only)” access without a 2FA bypass. A maintainer approves the staged package on npmjs.com with 2FA.

Code under Apache-2.0. Specifications by the MORS contributors, [MORS — Measurable Open Roleplay Standard](https://mors-rp.org), CC BY 4.0. Schemas, tests and example data are CC0. See the [upstream licensing terms](vendor/mors/LICENSE.md) and [bundled components](THIRD_PARTY.txt).
