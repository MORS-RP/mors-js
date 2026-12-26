# Engine 0.2.2 verification and readings

## Scope and reproducibility

This release uses [MORS da3ce215db1fb7f4da3f2767f652e4effc2582f8](https://github.com/MORS-RP/mors/tree/da3ce215db1fb7f4da3f2767f652e4effc2582f8), retrieved on 2026-12-26. [MORS_COMMIT](vendor/MORS_COMMIT) and [SHA256SUMS](vendor/SHA256SUMS) identify the 490 files in the active checkout. The Rust and JS reference tables at the release pin compare byte for byte. The runner reads the fixtures and their references directly. No case id controls execution, scoring or exclusions.

Engine depends on [Logic 0.3.0](https://www.npmjs.com/package/@mors-rp/logic/v/0.3.0) from npm. Logic 0.3.0 adds host functions, access metadata and synchronous staged-write hooks. The expression evaluator stays in Rust. The lockfile records the registry tarball and its SHA-512 integrity hash. A fresh consumer installs the packed Engine with Logic resolved from npm and checks both the version and the hash against the lockfile. The [Rust package](https://github.com/MORS-RP/mors-logic-rs) and Engine have independent staging workflows. Each stages the tested archive with provenance for maintainer approval.

Engine 0.2.2 is a patch release. Round 6 corrects behaviour within the existing Preset, Lore, State and Trace formats. Host calls, saved commits and the Logic dependency remain compatible. Applications that read the former custom stop list should read standard Lore decisions for new traces.

### Open Preset question

At this pin, §6.4 says a whitespace-only field becomes empty, including the depth prompt. §6.2 says whitespace counts as text after name substitution. The [one-space fixture](vendor/mors/tests/preset/cases/hawser-depth-space-01.case.json) explicitly expects a one-space message and a missing-history warning. Applying §6.4 literally gave 134/135. We follow the specific §6.2 rule for all whitespace-only depth prompts until the text and fixture agree. An empty prompt contributes nothing. Nonblank depth prompts and all other listed fields are trimmed before substitution. Examples and lore text retain their edges. No fixture or comparison was changed.

## Results

| Check | Local result | What ran |
| --- | ---: | --- |
| Native Logic | 775/775 | 738 templates, 31 expressions, 6 RNG rows |
| WASM Logic | 775/775 | Same data through the public JS binding |
| Lore addressed rolls | 16/16 | Hash, SplitMix64, uniform value and weighted choice where listed |
| Lore 0.1 portable | 83/83 | Keyword and Extended cases |
| Lore 0.2 | 16/16 | Conditions, history, activation caps, effects and per-chat switches |
| State 0.1 | 81/81 | Transitions, imports, migrations, manual operations and replay |
| Lore native snapshots | 10 skipped | Informative policies for other engines, excluded per tests/FORMAT.md |
| Preset | 135/135 | Load, assembly, commit, cases with partial expectations and diagnostics |
| Trace 0.3 | 345 checked | 246 Preset projections including refusals and 99 integrated Lore assemblies |
| Additional integration tests | 24/24 | State levels, edits, branches, display, adapters, deadlines, rollback, attribution and private traces |
| Browser | Passed | Chromium 156.0.8078.4, HTTP modules, WASM, module worker, capture, Web Crypto, both traces and detached DOM display checks |
| Installed packages | Passed | Engine archive and registry Logic in a fresh directory, strict TypeScript consumer, actual README example and a fixture turn |
| Other Logic runtimes | Passed | Repeated evaluations of a custom host in Node and Bun |

Five additional integration scenarios cover field trimming and untouched examples and lore, single-string prefill including continuation, mixed ranks with exclusions and State ownership, nested capture collisions with rollback and scalar delete, and standard Trace stops, roles and budgets. The private-trace test also checks the 31/32-byte digest key boundary.

The conformance denominator follows the listed fields and policies in [tests/FORMAT.md](vendor/mors/tests/FORMAT.md). There were zero malformed cases. Each Lore case is also assembled with a small bridge preset to exercise references between the modules. That additional projection has its own layout and cost settings. Only the standalone activation is compared to the case's Lore expectations.

The test-only Trace check uses the vendored JSON Schema (draft 2020-12) and local checks for the producer's one-turn records under §7. These cover record claims and ordering, input and reference consistency, placements, origins, read roots, picks, staging, commits, captures and strip ranges, transforms, removals, continuations, state and redaction. Fold checks use the engine's resolved-operation helpers. Checks requiring unavailable plain values are limited to what can be compared after redaction. The integration and browser traces are checked separately from the 345. There is no independent checker result or claim about arbitrary third-party traces. Hosted runs are recorded in [GitHub Actions](https://github.com/MORS-RP/mors-js/actions/workflows/conformance.yml).

Local toolchain used Rust 1.100.1, wasm-bindgen 0.2.130, Node 24.22.3, npm 11.19.1, and Bun 1.5.0. The full engine suite ran in Node. Browser and secondary-runtime checks are smoke tests. For commands see [README](README.md) and [CI](.github/workflows/conformance.yml).

## Bundle measurements

Measured with Logic 0.3.0 from npm and the compiled TypeScript output. The combined stream uses WASM, Logic index and glue, then the Engine modules in filename order. Bytes exclude declarations, documentation and npm archive metadata. JS files are concatenated for each size measurement, then compressed as one stream with `gzip -9nc`. Actual transfer size depends on the bundler and server.

| Component | Raw bytes | gzip bytes |
| --- | ---: | ---: |
| Logic WASM | 1,863,265 | 520,631 |
| Logic ESM wrapper and generated glue | 18,006 | 4,142 |
| Engine ESM including the display module, worker, validators and Unicode table | 900,904 | 148,279 |
| Combined | 2,782,175 | 673,941 |

The display module accounts for 113,921 bytes (32,864 gzip) within the Engine row. The [parse5](https://parse5.js.org/) 8.1.1 tokenizer and its entities 9.0.0 decoder supply HTML raw-text modes, character references, source offsets and SVG name adjustments. Bundling their used interfaces alone with the same esbuild settings gives 109,545 bytes (30,817 gzip). This build-time dependency ships inside the ESM module for Node and the browser. Hosts need no DOM shim or additional import map entry. See [third-party notices](THIRD_PARTY.txt).

The validators are compiled from the pinned schemas with Ajv standalone during the build. The generated module bundles its helpers and Unicode 16.0 common and full case folding data. The published file list excludes the test corpus, compiler, browser harness and development dependencies.

## Display and questions for the Preset and Trace editors

The existing allowlist covers every required removal in [Preset §11 item 4](https://github.com/MORS-RP/mors/blob/da3ce215db1fb7f4da3f2767f652e4effc2582f8/spec/preset/0.1/spec.md#11-data-is-inert-security). No listed element or URL needs a looser rule. The following differences concern additional removals and the limits of formatting support.

- **Required removals.** Discard script, iframe, frameset, object, select, textarea and SVG foreignObject subtrees. Omit frame, embed, input, form, button, meta, base, link, set, animate, animateMotion and animateTransform tags, comments and event handlers. Button and label text stays visible. An unknown tag appears as text with its opening angle bracket escaped, including a closing tag such as `</thinking>`.
- **Stricter removals.** Also discard template, noembed, noframes and noscript subtrees and declarations. Unwrap fieldset, label and option. Drop attributes outside the allowlist, including srcset, even when individual URLs could be safe. HTML formatting, tables, lists, headings, img, details, summary and common SVG shapes, gradients and filters survive. Unsupported markup such as picture, SVG image or textPath is shown as text.
- **References.** Decode character references and remove whitespace and controls before checking URL attributes. Allow relative URLs, fragments, HTTP(S) and mailto. Data URLs need an image media type and a comma or parameter separator, only on HTML img src. SVG href and xlink:href require one nonempty local fragment. The host controls network access, image decoding and fragment ID isolation.
- **CSS.** Keep HTML style text and inline CSS. Quote and escape serialised attribute values. A literal less-than in SVG style can begin a node, so encode it there and in unterminated style tails. This is the one qualification to preserving style text verbatim. Selectors, CSS url() and imports remain host policy. The host must sanitise the final HTML after Markdown or other rewrites. The draft leaves malformed markup recovery, CSS isolation and resource policy open.
- **Trace §2.6.** The reply and reasoning display fields hold the sanitised text handed to the host before further rendering. Redaction uses those same strings. Raw and stored values keep their existing meanings.

### SillyTavern observations

In a temporary SillyTavern 1.20.1 profile, the synthetic Ember Card rendered on both the reply and the reasoning. The SVG gradient and inline border survived, the reply disclosure toggled, and Forbid external media removed the external CSS background while keeping the colour. SillyTavern prefixes selectors with `.mes_text ` and rewrites class names. A matching element outside message text remained unaffected. The prefix is shared by all message bodies, so it does not isolate one message from another. Reasoning lives in a sibling `.mes_reasoning` element. It gets inline styling but the prefixed rule does not colour its heading. Keyframe names are shared.

**Native regex scripts.** With a matching display script enabled in the same ST preset, the native AI-output rule ran after the extension's BEFORE_REGEX hook. The resulting DOM contained the ST wrapper around the MORS card. A converted rule can therefore apply twice, change the markup again, or miss if the first pass consumed its match. Only the MORS pass appears in the engine trace. The extension leaves the host's regex settings and ordering alone.

## API and implementation decisions

- The synchronous loading functions consume parsed JSON or text after one asynchronous WASM initialization. A schema refusal has no usable preset. Other load errors can coexist with usable items, so a host may choose its own acceptance policy. Dispose a compiled preset only after all of its turns have finished.
- The Rust host API owns syntax, expressions, declaration checks, capabilities, choices, picks, resource limits and random draws. Rust and WASM use the same evaluator. Values cross the boundary as JSON snapshots. This simplifies ownership but costs serialization time and memory for large histories or state maps. See the [native report](https://github.com/MORS-RP/mors-logic-rs/blob/b1d2e9d2e422bae0278aadb44d8547619956fc2d/NOTES.md) for Logic readings, including portable regex details.
- RegExp matching and substitution run in a serial worker queue. The deadline can terminate the worker and the next job starts a fresh one. An overloaded queue increases overall latency. The worker is an asset for browser packaging. The implementation uses strict TypeScript for public host data and central result types. Schema-checked file contents and diagnostic and trace projections retain open JSON records.
- A turn holds its own execution context via a weak reference keyed by the returned object. Its caller owns the messages, commits and event history. Each assembly reconstructs the supplied path. This avoids persistent caches and invalidation on a branch change. The cost grows with the length of the path and the size of the state snapshots.
- Traces are optional, single-generation documents. A commit projection supersedes the assembly-only projection. A preview omits the commit stage. Replayed mode describes a generation the host re-ran. The host can attach ordered send, edit, manual and reprocess events. The producer leaves `replayable` false and does not embed an input bundle.
- The loader never sends a document, calls a model or persists a key. The HMAC key is caller-owned. Trace protection does not extend to the in-memory turn, host events, raw or stored messages. Sensitive ids, lengths, numeric state, settings and input fingerprints can remain visible even with HMAC. Treat all exports as private.
- The pure `stateStep` interface accepts declarations and one action. Its result carries the next host-owned chat, the head, optional event and export, plus diagnostics. The S2 implementation replays the supplied history. S1 and limited-window modes can use the same path while it is available. Rebuild uses stored baselines and can cost quadratic time in the number of messages. Snapshots and traces rely on Web Crypto.
- The earlier upgrade from 0.1 to 0.2 changed the capture record shape. There is no lossless inverse from older flat operation lists to capture boundaries. Keep the prior chat and raw texts when upgrading. Each current record and each effect or manual batch advances state atomically. An optional agent input carries already resolved parts only. No agent runtime, Chat file codec or storage backend is bundled.

## Round 6 and earlier draft readings

The implementation used the pinned text, schemas and case format. The editors' engine and the checker source were not consulted. These decisions describe where a host needs a convention or where two passages need to be read together.

| Section and exact wording | Interpretation and reason |
| --- | --- |
| State §3.2, “A default that does not fit its type is a load warning”, and §3.4, “or a numeric string” | A string default for a number fails the type test before coercion. Keep the written default and warn once. A later write may convert the same string, since the conversion rule applies when conforming. |
| State §§3.4 and 6.3 | Duplicate keys after template expansion fail immediately with `key_collision`, including in maps under lists. Normalisation can separately detect a collision. Either failure rolls back every match of that capture and protects its text from stripping. |
| State §3.7, “a string literal naming a **declaration path**”, and §4.2, “Reads of a namespace that no bound owner holds, or of a variable its owner does not declare, give `null`.” | Check local declaration paths at load. A permitted foreign dependency can be absent, so retain its call and return null until the declaration is available. Restrict computed reads to a filtered view of permitted variables. |
| State §14, “a book without a namespace”, and §8.1, “the lorebook of the binding for a lore part” | A recorded book without a current namespace has the generic writer `lore`. Check the particular book’s dependencies when making the part. An operation on an absent destination waits. The format does not preserve old writer declarations. |
| State §5.1, “a non-empty JSON string”, and §6.2, “may also be `[<capture template>]`” | Quoted JSON bracket keys are literal resolved keys. Expand unquoted bracket templates, trim the result and quote it once. Compare dot and bracket forms by their decoded segments when merging group seeds. |
| State §5.2 | A delete on null has no effect. Text, numbers, booleans and lists without a key fail with `not_keyed`. Keyed upsert matches before conforming the whole list. |
| State §6.5, “except any such range that overlaps” | Remove the entire successful range from the strip candidates before taking the union, even if only one code unit overlaps. This preserves failed matches intact without suppressing adjacent successes. |
| Preset §9.6, “once per block, capture or entry that tried”, and State §8.2, “once per item that tried” | At S0 a capture without a match has no operation to try. Warn for a matching capture, even though its recorded operations are empty. A matching timeout is still an error. |
| State §9.2, “the first member's seed is kept” | The rule says what to do between cards. Repeated paths on one card retain their listed order. Greeting seeds stay attached to their own swipe. |
| State §10.3, “the operations of the deleted messages' active swipes on namespaces that no bound owner holds” | Preserve waiting operations in original order after the value and lock differences. Do not retain a whole capture for a single pending operation, since the bound part of it is already reflected in the fold. |
| State §12.3, “every `sha256` given for an active swipe matches” | Align by position and the receiving chat’s active index. Check available hashes of active swipes, report one hash finding, and ignore inactive mismatches. Export all locally held swipes with hashes. |
| Preset §8.2, “the target's manual commits”, and §9.4, “before the target's manual commits” | Continue content sees the target’s manual corrections, while locks and step limits for the new writes use the target baseline. On commit replay the new lore, the combined template and picks, captures, retained or replaced parts, then manual changes. |
| Preset §14, “the block's id”, and State §14, “the key of the target's namespace” | Use the block id and target position for runtime template denials. Use the namespace key for bind-time denials. This keeps diagnostics attributable to the block that executed. |
| Lore 0.2 §6.10, “It is not bound for the run” | Remove excluded books before grouping and binding. A separate load of the full library still describes that library. Filter before loading for chat-specific load diagnostics. A token override clears the inherited fraction and leaves other budget members intact. |
| Lore 0.2 §6.11, “Each item that names a group of its scope covers all its members”, and §6.6, “namespace” | Scope group conditions with the Lore namespace, independent of the State key. Evaluate lazily in group, binding and document order, once per condition per activation. A group can constrain an entry in another binding. |
| Lore 0.2 §11 L2-Q2 and Trace §§1.2, 2.4 | Both `state_condition` and `max_activations` now appear as standard eligibility stops. Their turns keep the complete Lore record, including deliveries and the nullable budget limit. Only `at_depth` and actual Author’s Note deliveries carry roles. A separate account of condition reads, the Lore part and per-chat inputs still awaits a Trace format. Existing committed operations remain in the State commit. |
| Trace §3.7, “a key that a capture took from a text” | Treat every bracket key as sensitive, including in an error or lock diagnostic, because a recorded path no longer identifies which characters came from the author. Emit `[?]` and the protected `keys` in path order. |



## Readings and limits

These are the places where the documents left a choice, conflicted, or needed a concrete host convention. Section references use the pinned drafts.

| Source and wording | Decision |
| --- | --- |
| Preset §§4.3 and 7.8 | Parentheses around a bare option root give a parse error at the closing parenthesis. Use `opt.a`. |
| Lore §6.5, “among all bound books” | Unambiguous for an ordered binding array. Enumerate accepted books by chat, persona, character and global, keeping input order within each kind. Explicitly ranked books count toward the zero-based positions before their own ranks take effect. Excluded and rejected books have no position. Resolve ties by binding id in code point order. State uses the same order, including positions occupied by 0.1 books. |
| Lore cases, tests/FORMAT.md, “seed” | One Keyword fixture omits it. The bridge uses a deterministic zero seed. The runner reports a case error if an omitted seed would actually affect a random draw. |
| Lore §6 step 7, “a match across the … that joins them counts”, and Trace §2.4, “whose text … or emits … matched” | Attribute keyword matches using offsets in the folded buffer and tags to their emitting entries. Regex attribution uses the first match span in the NFC buffer. A pattern with multiple separate matches can have additional contributors omitted from this informative field. Admission uses the complete buffer. |
| Preset §8.1, “decides (drop it, or convert it)” | The adapter drops unsupported trailing assistant messages and preserves the canonical list. The single-string prefill joins trailing assistant messages with a blank line, including the partial text on a continuation. The original message boundaries remain available as `prefillMessages`. Only the final message can start a reply as specified in §9.4. |
| Preset §8.3, “the host's real limit wins” | Without a host limit, keep the full prompt. The default counter is the conformance counter. An app is responsible for reserving tokens and supplying its provider's counter. |
| Preset §9.4, “an element whose key matches an existing one” | Merge by structural JSON equality, using the first matching existing object. An absent key has no match. JSON Patch operates on a private copy and rejects a final result without a root value. |
| Preset §9.6, “S1, chat state”, and §10.3, “current state (S1)” | Both stateful levels can reconstruct the supplied path. For historical transforms S1 uses current state and S2 uses state through that message. Hosts retaining only S1 state can carry writes from discarded branches. |
| Preset §10.4, “SHOULD allow at least 50 ms” and “a size limit” | Default to 100 ms per matching job, excluding startup and queue wait, including message transfer. A transform with an intermediate result above 16 Mi UTF-16 code units is treated as timed out. Native RegExp syntax and Unicode properties depend on the JS runtime. The portable-profile lint is a separate syntax scan. Exotic patterns beyond the fixtures may expose differences. |
| Trace §3.7, “the user's secret” | Default to length redaction. An explicit HMAC key must contain at least 32 bytes and cannot be the public test key. Keys and text use separate opt-ins. No redaction is applied to host storage. |
| Trace §7, “a skipped check neither passes nor fails” | The local checks only compare values the producer test can reconstruct. Plain-text fixtures exercise the state fold. Private integrations separately check HMAC digests, hidden fields and visible structure. |

Specifications © 2026 The MORS contributors. [MORS — Measurable Open Roleplay Standard](https://mors-rp.org), CC BY 4.0. Pinned schemas, examples and tests are CC0. Source code is Apache-2.0.
