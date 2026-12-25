# @mors-rp/engine

[![@mors-rp/engine on npm](https://img.shields.io/npm/v/@mors-rp/engine?logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/@mors-rp/engine)
[![Monthly npm downloads](https://img.shields.io/npm/dm/@mors-rp/engine?color=007ec6)](https://www.npmjs.com/package/@mors-rp/engine)
[![CI on main](https://img.shields.io/github/actions/workflow/status/MORS-RP/mors-js/conformance.yml?branch=main&label=CI&logo=githubactions&logoColor=white)](https://github.com/MORS-RP/mors-js/actions/workflows/conformance.yml)

An embeddable TypeScript / ESM engine for MORS Lore 0.1, Preset 0.1 and Trace 0.3. The host supplies the active chat path, model access and storage. The engine builds canonical messages, evaluates model output, and returns the data the host needs to keep. Its one runtime dependency is [@mors-rp/logic](https://github.com/MORS-RP/mors-logic-rs/tree/main/logic), the Rust interpreter compiled to WebAssembly.

## Install

Install the engine in your app with

```sh
npm install @mors-rp/engine@0.1.0
```

npm installs `@mors-rp/logic@0.2.0` automatically. The packages export ESM and TypeScript declarations. Use a modern JS runtime with WebAssembly, module workers, Web Crypto, Intl and structuredClone. In the browser, serve the compiled modules with their relative paths intact, map `@mors-rp/logic` to its index module, and serve the WASM asset as `application/wasm`. With a bundler, ensure the WASM asset and `regex-worker.js` plus its imports are copied and the site's CSP permits them. `init(urlOrBytes)` can override the default binary location.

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

## Traces and privacy

Tracing is off by default. Use `trace: true` for length redaction, or `trace: { mode: 'recorded', key, events }` for HMAC-SHA256 with a secret random Uint8Array of at least 32 bytes. Keep the key outside the trace. Use the same key to compare two runs privately. The returned event objects and `turn.assembly` are **unredacted**. Export only the projected trace, and review it first. Identifiers, numbers, lengths and input fingerprints can still disclose information.

`turn.trace` covers assembly. `done.trace` covers the same generation through commit. Keep the latter when available. `mode: 'preview'` omits commit, even if the caller asks for a commit result. Use `'replayed'` when reconstructing a generation from supplied inputs. Text and book keys are independent opt-ins (`includeText`, `includeKeys`). For a schema refusal, call `await refusalTrace(json, diagnostics)`.

## Reproduce from source

Use Node 24 and npm. The lockfile pins Logic 0.2.0 from npm and records its SHA-512 integrity hash.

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

Engine 0.1.0 targets [MORS ea67eb491f90d0124e325f029590027ee48808f5](https://github.com/MORS-RP/mors/tree/ea67eb491f90d0124e325f029590027ee48808f5). The suite with Logic 0.2.0 passed 775/775 Logic rows in both Rust and WASM, 16/16 Lore roll vectors, 81/81 portable Lore cases, 105/105 Preset cases and 12 integration tests. Ten informative native snapshots were skipped. The case runner checked 269 generated traces against the schema and local producer checks for §7. Chromium exercised WASM, module workers and HMAC. The [active pin](vendor/MORS_COMMIT) identifies the inputs used by each checkout.

## Release process

After CI passes on the release commit, push an `engine-v<version>` tag that matches the version in `package.json`. The [npm workflow](.github/workflows/npm.yml) skips versions already on npm, verifies the registry dependency, runs the full suite and stages the tested archive with provenance. The repository must be public and the `NPM_TOKEN` secret must have granular “Read and write (stage only)” access without a 2FA bypass. A maintainer approves the staged package on npmjs.com with 2FA.

Code under Apache-2.0. Specifications by the MORS contributors, [MORS — Measurable Open Roleplay Standard](https://mors-rp.org), CC BY 4.0. Schemas, tests and example data are CC0. See the [upstream licensing terms](vendor/mors/LICENSE.md) and [bundled components](THIRD_PARTY.txt).
