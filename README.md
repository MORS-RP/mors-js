<p align="center">
  <a href="https://mors-rp.org">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/mors-header-dark.svg">
      <img src="./assets/mors-header.svg" width="100%" alt="Merge the walrus beside the MORS wordmark — Measurable Open Roleplay Standard">
    </picture>
  </a>
</p>

<h1 align="center">@mors-rp/engine</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@mors-rp/engine"><img alt="@mors-rp/engine on npm" src="https://img.shields.io/npm/v/@mors-rp/engine?logo=npm&amp;logoColor=white&amp;color=AF0125"></a>
  <a href="https://www.npmjs.com/package/@mors-rp/engine"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/@mors-rp/engine?color=0011AA"></a>
  <a href="https://github.com/MORS-RP/mors-js/actions/workflows/conformance.yml"><img alt="CI on main" src="https://img.shields.io/github/actions/workflow/status/MORS-RP/mors-js/conformance.yml?branch=main&amp;label=CI&amp;logo=githubactions&amp;logoColor=white"></a>
  <a href="https://github.com/MORS-RP/mors/tree/15815de9214b420bed27e72afbb7fdf13e8b1c77"><img alt="MORS draft · December 2026" src="https://img.shields.io/badge/MORS-draft-06664A"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#a-chat-turn">Quick start</a> ·
  <a href="#host-contract">Integration</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#state-01-and-migrating-to-engine-02">State</a> ·
  <a href="#traces-and-privacy">Trace</a> ·
  <a href="#conformance">Conformance</a> ·
  <a href="https://docs.mors-rp.org">MORS docs</a>
</p>

**Run MORS presets and lorebooks in a JavaScript or TypeScript chat app.** The engine builds the prompt, applies rules to each reply and tracks state across swipes and branches. Your app chooses the model, sends the request and saves the conversation.

Want to use MORS in a chat today? The [SillyTavern extension](https://github.com/MORS-RP/SillyTavern-MORS) uses this engine and includes a Trace viewer for each message.

## Install

```sh
npm install @mors-rp/engine@0.2.3
```

The package ships ES modules and TypeScript declarations. npm installs its only runtime dependency, [@mors-rp/logic](https://github.com/MORS-RP/mors-logic-rs/tree/main/logic) 0.3.0, the Rust interpreter compiled to WebAssembly.

<details>
<summary>Browser setup, bundlers and WebAssembly</summary>

Use a runtime with WebAssembly, module workers, Web Crypto, `Intl` and `structuredClone`. In a browser, keep the relative paths between compiled modules, map `@mors-rp/logic` to its index module and serve the WASM binary as `application/wasm`.

When bundling, copy the WASM binary, `regex-worker.js` and the worker's imports. Allow the modules, worker and WebAssembly in your content security policy. Use `init(urlOrBytes)` to override the binary location. The [browser test](test/browser.mjs) shows a working import map and server.

</details>

## A chat turn

A boat enters a canal lock. The model describes the gate opening and adds `[LEVEL 5]`. The preset captures the number, raises the water level by five and removes the tag from the story.

![The model replies “The gate opens. [LEVEL 5]”. After commit the stored message reads “The gate opens.” and chat.level is 5.](./assets/canal-lock.svg)

Save this as `canal.mjs` and run `node canal.mjs` with Node.js 24. The example uses a fixed reply, so you can run it without an API key.

```javascript
import { init, loadPreset, assemble, commit } from '@mors-rp/engine'

await init()
const { preset, diagnostics } = loadPreset({
  format: 'mors.preset', version: '0.1', id: 'canal', name: 'Canal lock',
  variables: [{ scope: 'chat', name: 'level', type: 'number', default: 0 }],
  blocks: [{ id: 'gauge', content: 'Water level {{ chat.level }}. Mark changes with [LEVEL n].' }],
  captures: [{
    id: 'raise', strip: true, pattern: '\\[LEVEL ([0-9]+)\\]',
    ops: [{ op: 'add', var: 'chat.level', value: '$1' }],
  }],
})
if (!preset) throw Error(JSON.stringify(diagnostics))

try {
  const turn = await assemble({ preset, trace: true })
  const reply = await commit(turn, { id: 'a1', text: 'The gate opens. [LEVEL 5]' })
  console.log(reply.stored)                 // The gate opens.
  console.log(reply.stateAfter.chat.level)  // 5
} finally {
  preset.free()
}
```

Change `[LEVEL 5]` to `[LEVEL 2]` and run it again. The stored sentence stays the same and the level becomes `2`. To inspect the prompt, log `turn.messages` before calling `commit`. The report for the whole turn is in `reply.trace`.

## Host contract

| Step | Engine | Your app |
| --- | --- | --- |
| Load | `init`, `loadPreset`, `loadLorebooks` | Read the files, inspect diagnostics and reuse the compiled preset. |
| Send | `processMessage` | Save the user's transformed message and its commit once. |
| Assemble | `assemble`, `turn.toChatMessages` | Supply the active history, token budget and model capabilities. Send the resulting request to your provider. |
| Accept | `commit` | Save `stored`, `raw`, `commit` and `activated` on the chosen reply. Render `display` under your own policy. |
| Revisit | `displayMessage`, `manual`, `reprocess` | Render history, edit variables or replace captures on a particular message. |

<details>
<summary>Complete adapter example for a chat app</summary>

The app supplies a tokenizer, a model call and storage. Here `app.history` already contains the user's stored message. Compile once per preset. Call `dispose()` after the last in-flight turn finishes.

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

</details>

<details>
<summary>Loading presets and activating lorebooks</summary>

`loadPreset` and `loadLorebooks` accept JSON values or JSON text. A schema refusal returns a null preset. Static errors can leave a usable preset with invalid items disabled. Inspect `ok` and `diagnostics` at load time. Give each book a unique binding without a slash. The default rank is the zero-based position among all bound books, ordered by kind (chat, persona, character, global) and then by input order. Explicit integer ranks replace individual positions. Ties use the binding id in code point order.

Before name substitution, the engine trims five card fields — `description`, `personality`, `scenario`, `system_prompt` and `post_history_instructions`. The depth prompt, persona description, example messages and lore entry text keep their surrounding whitespace at this step.

Pass `books` and optional `loreSettings` to `assemble` for integrated activation. Use `activate(books, input)` to run Lore on its own. Manual activations use `binding/entry` strings. Retrieval evidence uses objects with `binding` and `entry`. An empty author's note retains its slots. Omit the note or use `null` to leave it out.

For standalone Lore 0.2 with State, pass `stateLevel`, `preset`, `state` and `global` to `activate`. Omitting `stateLevel` there simulates a host without State. The result includes `lore_part` and `staged`. Use `lore: { exclude, budget, entries }` for per-chat switches, or `loreSettings.lore` in `assemble`. If your app already activated the entries, pass their text in `lore` and supply `stateBooks` for declarations and effects.

</details>

<details>
<summary>Token budgets, seeds and model adapters</summary>

`assemble` and `commit` are asynchronous. Pass the original turn to `commit` and keep its inputs stable until it finishes.

- **Budget** · Reserve space for the reply before setting `limitTokens`. Supply a synchronous `countTokens(text, ref?)` that returns a nonnegative integer. The default counts one unit per four Unicode code points, rounded up per message.
- **Reproducibility** · `seed` accepts a uint64 decimal or hexadecimal string, a bigint or a zero-argument supplier. The default comes from Web Crypto. Time fields are null when you omit the clock.
- **Delivery** · `turn.messages` preserves canonical order. `toChatMessages` returns `{ messages }` for OpenAI and puts system text in a separate `system` field for Anthropic. The preset's `delivery.merge_system_messages` supplies the default.
- **Prefill** · Set `model.prefill` to match what the adapter will send. The single string `turn.prefill` joins trailing assistant messages with a blank line (`\n\n`). `turn.prefillMessages` retains each message. The engine drops unsupported prefills from the request and reports `assembly.prefill_unsupported`. If a response echoes the prefix, pass `includesPrefill: true`. For a continuation, send only the new suffix to `commit`.

</details>

<details>
<summary>History, swipes and interrupted replies</summary>

Supply history oldest first, with stable IDs. Keep hidden messages on the path. Represent alternative replies as `{ swipes, active }` and preserve `raw`, `commit`, `activated` and manual operations per swipe.

**Pass the state from before the supplied history.** Passing the final state alongside the same history applies its operations twice.

Swipes, regeneration and continuation take an optional assistant `gen.target` ID. Replace the correct record or append a swipe in the host. A kept stopped response can have stored text and a null commit. Failed, quiet, impersonation and discarded turns contribute no commit.

`processMessage(input, message, edit?, depth?)` runs send or edit transforms. `manual(preset, state, ops, messageId?, swipe?)` returns a validated manual batch and the updated state. Attach the batch to the active swipe, or update the start state for empty history. `reprocess(input, id)` recomputes captures on stored text and returns a replacement commit. Each operation also returns an event for the next trace.

</details>

## Examples

| Try it | Files in this repository |
| --- | --- |
| Follow the canal lock example through a full preset with a counter, two captures and separate display rules. | [Canal lock](vendor/mors/tests/preset/presets/lock.json) |
| Explore narration options, lore triggers and prompt blocks. | [Lantern preset](vendor/mors/examples/preset/lantern.json) · [Harbor Town lorebook](vendor/mors/examples/lore/harbor-town.json) |
| Inspect the state of a ferry crossing and the declarations behind it. | [Ferry ledger](vendor/mors/examples/state/README.md) |
| Compare the same example turn with and without text. | [Full trace](vendor/mors/examples/trace/lantern-turn.json) · [Redacted trace](vendor/mors/examples/trace/lantern-turn.redacted.json) |

## State 0.1 and migrating to Engine 0.2

How long should a preset remember a value? A buoy flashes once, the lock keeps its water level between turns, and the same home port can appear in many chats.

![A signal buoy represents turn.signal for one turn, a lock gauge represents chat.level for this chat, and a lighthouse represents global.port across chats.](./assets/state-scopes.svg)

- **`turn.*`** starts each prompt assembly at the declared default or `null`.
- **`chat.*`** follows the selected history. With S2, switching swipes also changes which updates the engine replays.
- **`global.*`** comes from your app's cross-chat store. A preset can read these values. Only the host can change them.

Lorebooks can own variables within the same chat. For example, [The Reach](vendor/mors/examples/state/the-reach.lore-fragment.json) tracks the first ferry crossing in `state.reach.crossed`. A preset declares access to the namespace in `uses`.

### Saving state

In a chat app, persist the accepted message's `commit` with its active swipe. If you only need state transitions, `stateStep(chat, action)` operates on JSON data without reading files, calling a model or writing to storage.

| Level | What you can rely on |
| --- | --- |
| **S2** · default | The engine replays the supplied path, including swipe choices and edits. Use `stateLevel: { level: 'S2', window: 20 }` to advertise a shorter guarantee. |
| **S1** | Chat state persists. Earlier edits and branches have no rollback guarantee. |
| **S0** | Rules can match and strip tags. Writes do not persist. |

<details>
<summary>Spend a coin, lock the balance and restore a saved snapshot</summary>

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

Pass parsed preset JSON or State declarations as `chat.preset`. A compiled preset carries WASM handles and belongs in `assemble`. Provide books as bindings with a `json` field. The result contains a new `chat`, the derived `state`, diagnostics and, where applicable, a trace `event` and the message's `commit` and `stored` text.

</details>

<details>
<summary>State actions, ownership and replay</summary>

- `head` derives state. `send`, `greeting` and `reply` accept text in a State-only host. A reply can carry resolved template writes, picks, admitted Lore references and external agent parts. For full presets with transforms, use `assemble`, `commit` and `processMessage`. Apply each result once.
- `select_swipe`, `edit`, `manual`, `delete`, `fork`, `reprocess`, `rebuild` and `bind` change the supplied path or documents. Deleting a middle message records a manual fold. Deleting the last message rolls back. Reprocessing uses stored text. Rebuilding prefers raw text.
- Supply the returned `start`, `history` and `versions` from `chat` to the next assembly. `cardSeeds(cards)` supplies start seeds in member order for a new chat.
- State operations use the current owners, dependencies, writers and locks. Automatic operations share a message baseline. The commit stores the requested value, so earlier history edits can change the result when the engine reapplies the rules. Your app handles agent execution and conversion of MORS Chat files.

</details>

<details>
<summary>Migrating captures and importing S2 snapshots</summary>

A successful capture now records `{ capture, binding?, ops }`. Check `capture_errors` for failures. Earlier Engine versions stored one flat list or a single error. The flat list does not identify capture boundaries. Preserve the original records and reconstruct captures from raw replies and the original declarations where available. To carry only the current head, import a head-only snapshot. This loses the ability to reconstruct earlier history from the snapshot.

S2 exports include the log, per-swipe SHA-256 hashes and owner versions. A mismatch on import uses the head as the start base and reports `state.import`. **Exported snapshots contain unredacted story data.**

</details>

## Traces and privacy

Tracing is **off by default**. With `trace: true`, the engine records text lengths in place of message text. In the [canal example](#a-chat-turn), the stored sentence becomes `{ "$redacted": { "length": 15 } }` in the trace. The water level remains visible.

![The stored message “The gate opens.” appears as a length of 15 in the redacted trace. The numeric value of chat.level remains 5 on both sides.](./assets/private-trace.svg)

`turn.trace` covers prompt assembly. After `commit`, keep the returned `trace` for the whole generation. To compare hidden text across runs, supply the same private key for both runs. The engine adds a keyed digest alongside each redacted length.

**Review a trace before sharing it.** Export only the projected trace. Identifiers, numbers, lengths and input fingerprints can still disclose information. Returned event objects and `turn.assembly` are unredacted. Keep connection credentials out of engine inputs.

<details>
<summary>Private comparisons, trace modes and Lore 0.2 stop reasons</summary>

Use `trace: { mode: 'recorded', key, events }` for HMAC-SHA256 with a secret random `Uint8Array` of at least 32 bytes. Keep the key outside the trace. Use the same key to compare two runs privately. Text and book keys are independent opt-ins (`includeText`, `includeKeys`).

`mode: 'preview'` omits the commit from the trace even when the caller asks for a commit result. Use `'replayed'` when reconstructing a generation from supplied inputs. For a schema refusal, call `await refusalTrace(json, diagnostics)`.

Trace 0.3 records Lore 0.2 stops for `state_condition` and `max_activations` alongside the other eligibility decisions in `turns[0].entries`. Without a token limit, the trace reports `budget.limit: null`. A replay with no lore budget records an empty object in `run.settings.budget`.

</details>

### Inspect a trace in SillyTavern

Why did the lighthouse appear in the prompt while the storm stayed out? A trace can show the keyword that matched and the manual entry the player left off. Here is the [SillyTavern extension](https://github.com/MORS-RP/SillyTavern-MORS) showing an example with text and book keys enabled.

<p align="center">
  <a href="https://github.com/MORS-RP/SillyTavern-MORS#guided-tour"><img src="https://raw.githubusercontent.com/MORS-RP/SillyTavern-MORS/08299050178165d4167a5c26e1750c7c1e59bf98/examples/images/trace-lore.png" width="720" alt="The SillyTavern MORS Trace viewer shows two lore entries sent by keyword and pattern. A third entry was skipped because manual activation was not requested."></a>
</p>

## Display output

Save the original `stored` fields for history. Use `displayMessage(input, id)` to render an existing message and its reasoning at the appropriate state and depth. It runs only display rules.

The engine sanitises reply and reasoning fragments after display transforms. Formatting, disclosure elements, inline SVG, HTML style blocks and inline CSS can survive. Unknown model tags stay visible as text.

**Your app controls CSS isolation and resource loading.** Treat stored text and display strings as untrusted. The engine does not scope CSS selectors or filter CSS `url()` references or imports. Apply your own media and stylesheet policy and sanitise final HTML after Markdown, plugins or other rewrites. See the [display notes](NOTES.md#display-and-questions-for-the-preset-and-trace-editors) for URL attributes, Trace and SillyTavern behavior.

## Conformance

<img align="right" src="./assets/merge-11-mint.svg" width="100" alt="Merge smiling with his eyes closed">

**Engine 0.2.3 passed the portable test suites** for the [December 2026 draft](https://github.com/MORS-RP/mors/tree/15815de9214b420bed27e72afbb7fdf13e8b1c77). The runner also checked 345 generated Trace 0.3 documents against the pinned schema and local §7 invariants.

| Module | Verified cases |
| --- | ---: |
| Logic 0.3.0 · WebAssembly | 775 / 775 |
| Preset 0.1 · revision 17 | 135 / 135 |
| Lore 0.1 · revision 10 · portable | 83 / 83 |
| Lore 0.2 | 16 / 16 |
| Lore roll vectors | 16 / 16 |
| State 0.1 | 81 / 81 |

Ten native Lore snapshots for other engines are informative. The [verification report](NOTES.md) covers draft gaps, implementation choices and bundle measurements. The [pinned revision](vendor/MORS_COMMIT) and [SHA-256 manifest](vendor/SHA256SUMS) identify the exact inputs.

## Reproduce from source

<details>
<summary>Build the engine and run the test suites with Node.js 24 and npm</summary>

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

The packaging test packs Engine under `artifacts` and runs the TypeScript consumer and the chat adapter from this README in an isolated app. The app installs the Engine archive and resolves Logic from npm. The test compares the installed Logic version and integrity hash with the lockfile. Set `CHROMIUM_PATH` to use an existing browser. See the [Logic repository](https://github.com/MORS-RP/mors-logic-rs) for native builds and tests.

</details>

<details>
<summary>Release process</summary>

After CI passes on the release commit, push an `engine-v<version>` tag that matches the version in `package.json`. The [npm workflow](.github/workflows/npm.yml) skips versions already on npm, verifies the registry dependency, runs the full suite and stages the tested archive with provenance. The repository must be public and the `NPM_TOKEN` secret must have granular “Read and write (stage only)” access without a 2FA bypass. A maintainer approves the staged package on npmjs.com with 2FA.

</details>

## License and credits

Engine code is licensed under [Apache 2.0](LICENSE). The MORS contributors publish the [Measurable Open Roleplay Standard](https://mors-rp.org) specifications under CC BY 4.0. Schemas, tests and example data are CC0. See the [upstream licensing terms](vendor/mors/LICENSE.md) and [bundled components](THIRD_PARTY.txt).

Merge the walrus and the MORS wordmark come from the [official artwork](https://github.com/MORS-RP/mors/tree/main/website/src/assets). See the [MORS name and logo policy](https://github.com/MORS-RP/mors/blob/main/TRADEMARK.md).
