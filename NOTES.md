# Engine 0.1.0 verification and readings

## Scope and reproducibility

The release rehearsal used [MORS ea67eb491f90d0124e325f029590027ee48808f5](https://github.com/MORS-RP/mors/tree/ea67eb491f90d0124e325f029590027ee48808f5), retrieved on 2026-12-25. [MORS_COMMIT](vendor/MORS_COMMIT) and [SHA256SUMS](vendor/SHA256SUMS) identify the 312 files in the active checkout. The Rust and JS reference tables at the release pin compare byte for byte. The runner reads the fixtures and their references directly. No case id controls execution, scoring or exclusions.

The [Rust package](https://github.com/MORS-RP/mors-logic-rs) and Engine have independent staging workflows. The initial development lock uses Logic 0.1.0 and the previous 721-row table. Results below are from an isolated run with a locally packed Logic 0.2.0 and the revision 2 fixtures. Logic 0.2.0 makes singleton read counts optional. `npm run use-registry` moves the active checkout to the approved version, checks the registry SHA-512 through npm and removes the old bootstrap files. The release workflow requires the registry lock, reruns the tests and stages Engine only for manual approval. Registry installation and npm provenance are separate release-time checks.

## Results

| Check | Local result | What ran |
| --- | ---: | --- |
| Native Logic | 775/775 | 738 templates, 31 expressions, 6 RNG rows |
| WASM Logic | 775/775 | Same data through the public JS binding |
| Lore addressed rolls | 16/16 | Hash, SplitMix64, uniform value and weighted choice where listed |
| Lore portable | 81/81 | Keyword and Extended cases |
| Lore native snapshots | 10 skipped | Informative policies for other engines, excluded per tests/FORMAT.md |
| Preset | 105/105 | Load, assembly, commit, cases with partial expectations and diagnostics |
| Trace 0.3 | 269 checked | 188 Preset projections including refusals and 81 integrated Lore assemblies |
| Additional integration tests | 12/12 | State levels, edits, branches, display, adapters, deadlines, rollback, attribution and private traces |
| Browser | Passed | Chromium 156.0.8078.4, HTTP modules, WASM, module worker, capture, Web Crypto and both traces |
| Installed packages | Passed | Offline installation in a fresh directory, strict TypeScript consumer, actual README example and a fixture turn |
| Other Logic runtimes | Passed | Repeated evaluations of a custom host in Node, Bun and Deno |

The conformance denominator follows the listed fields and policies in [tests/FORMAT.md](vendor/mors/tests/FORMAT.md). There were zero malformed cases. Each Lore case is also assembled with a small bridge preset to exercise references between the modules. That additional projection has its own layout and cost settings. Only the standalone activation is compared to the case's Lore expectations.

The test-only Trace check uses the vendored JSON Schema (draft 2020-12) and local checks for the producer's one-turn records under §7. These cover record claims and ordering, input and reference consistency, placements, origins, read roots, picks, staging, commits, captures and strip ranges, transforms, removals, continuations, state and redaction. Fold checks use the engine's resolved-operation helpers. Checks requiring unavailable plain values are limited to what can be compared after redaction. The integration and browser traces are checked separately from the 269. There is no independent checker result or claim about arbitrary third-party traces. Hosted runs are recorded in [GitHub Actions](https://github.com/MORS-RP/mors-js/actions/workflows/conformance.yml).

Local toolchain used Rust 1.100.1, wasm-bindgen 0.2.130, Node 24.22.3, npm 11.19.1, Bun 1.5.0 and Deno 2.9.10. The full engine suite ran in Node. Browser and secondary-runtime checks are smoke tests. For commands see [README](README.md) and [CI](.github/workflows/conformance.yml).

## Bundle measurements

Measured after the release WASM build and TypeScript compilation. Bytes exclude declarations, documentation and npm archive metadata. JS files are concatenated for each size measurement, then compressed as one stream with `gzip -9nc`. Actual transfer size depends on the bundler and server.

| Component | Raw bytes | gzip bytes |
| --- | ---: | ---: |
| Logic WASM | 1,834,919 | 514,592 |
| Logic ESM wrapper and generated glue | 16,260 | 3,673 |
| Engine ESM, worker, generated validators and Unicode folding table | 431,266 | 66,247 |
| Combined | 2,282,445 | 584,512 |

The validators are compiled from the pinned schemas with Ajv standalone during the build. The generated module bundles its helpers and Unicode 16.0 common and full case folding data. The published file list excludes the test corpus, compiler, browser harness and development dependencies.

## API and implementation decisions

- The synchronous loading functions consume parsed JSON or text after one asynchronous WASM initialization. A schema refusal has no usable preset. Other load errors can coexist with usable items, so a host may choose its own acceptance policy. Dispose a compiled preset only after all of its turns have finished.
- The Rust host API owns syntax, expressions, declaration checks, capabilities, choices, picks, resource limits and random draws. Rust and WASM use the same evaluator. Values cross the boundary as JSON snapshots. This simplifies ownership but costs serialization time and memory for large histories or state maps. See the [native report](https://github.com/MORS-RP/mors-logic-rs/blob/c495d3b7a6d295f346ab31631980ce3d3ac49dca/NOTES.md) for Logic readings, including portable regex details.
- RegExp matching and substitution run in a serial worker queue. The deadline can terminate the worker and the next job starts a fresh one. An overloaded queue increases overall latency. The worker is an asset for browser packaging. The implementation uses strict TypeScript for public host data and central result types. Schema-checked file contents and diagnostic and trace projections retain open JSON records.
- A turn holds its own execution context via a weak reference keyed by the returned object. Its caller owns the messages, commits and event history. Each assembly reconstructs the supplied path. This avoids persistent caches and invalidation on a branch change. The cost grows with the length of the path and the size of the state snapshots.
- Traces are optional, single-generation documents. A commit projection supersedes the assembly-only projection. A preview omits the commit stage. Replayed mode describes a generation the host re-ran. The host can attach ordered send, edit, manual and reprocess events. The producer leaves `replayable` false and does not embed an input bundle.
- The loader never sends a document, calls a model or persists a key. The HMAC key is caller-owned. Trace protection does not extend to the in-memory turn, host events, raw or stored messages. Sensitive ids, lengths, numeric state, settings and input fingerprints can remain visible even with HMAC. Treat all exports as private.
- The sparse crates.io index returned HTTP 404 for both `mors-logic` and `mors_logic` at the time of the check. No registration was visible. This does not reserve the name or guarantee acceptance. The native crate remains `publish = false`.

## Readings and limits

These are the places where the documents left a choice, conflicted, or needed a concrete host convention. Section references use the pinned drafts.

| Source and wording | Decision |
| --- | --- |
| Preset §4.3, “(opt).a reads opt.a”, and §7.8, “opt followed by . and a member name” | The Logic reference-host row requires a parse error at the closing parenthesis. The common parser follows the token rule, including for the engine. Authors can use `opt.a`. |
| Lore §6.5, “Without explicit ranks” | For a mixture of explicit and omitted ranks, retain explicit integers. Each missing rank is the kind index times the binding count plus its input index. Equal ranks use binding id in code point order. |
| Lore cases, tests/FORMAT.md, “seed” | One Keyword fixture omits it. The bridge uses a deterministic zero seed. The runner reports a case error if an omitted seed would actually affect a random draw. |
| Lore §6 step 7, “a match across the … that joins them counts”, and Trace §2.4, “whose text … or emits … matched” | Attribute keyword matches using offsets in the folded buffer and tags to their emitting entries. Regex attribution uses the first match span in the NFC buffer. A pattern with multiple separate matches can have additional contributors omitted from this informative field. Admission uses the complete buffer. |
| Preset §8.1, “decides (drop it, or convert it)” | The adapter drops unsupported trailing assistant messages and preserves the canonical list. The concatenated prefill has no delimiter. The original message boundaries remain available as `prefillMessages`. Only the final message can start a reply as specified in §9.4. |
| Preset §8.3, “the host's real limit wins” | Without a host limit, keep the full prompt. The default counter is the conformance counter. An app is responsible for reserving tokens and supplying its provider's counter. |
| Preset §9.4, “an element whose key matches an existing one” | Merge by structural JSON equality, using the first matching existing object. An absent key has no match. JSON Patch operates on a private copy and rejects a final result without a root value. |
| Preset §9.6, “S1, chat state”, and §10.3, “current state (S1)” | Both stateful levels can reconstruct the supplied path. For historical transforms S1 uses current state and S2 uses state through that message. Hosts retaining only S1 state can carry writes from discarded branches. |
| Preset §10.4, “SHOULD allow at least 50 ms” and “a size limit” | Default to 100 ms per matching job, excluding startup and queue wait, including message transfer. A transform with an intermediate result above 16 Mi UTF-16 code units is treated as timed out. Native RegExp syntax and Unicode properties depend on the JS runtime. The portable-profile lint is a separate syntax scan. Exotic patterns beyond the fixtures may expose differences. |
| Preset §11, “The full rendering contract is a later module” | Admit a small set of inert formatting elements with quoted class or title attributes. Escape other tag openings. Hosts that interpret Markdown or run plugins after this step must apply their final rendering policy too. |
| Trace §3.7, “the user's secret” | Default to length redaction. An explicit HMAC key must contain at least 32 bytes and cannot be the public test key. Keys and text use separate opt-ins. No redaction is applied to host storage. |
| Trace §7, “a skipped check neither passes nor fails” | The local checks only compare values the producer test can reconstruct. Plain-text fixtures exercise the state fold. Private integrations separately check HMAC digests, hidden fields and visible structure. |

Specifications © 2026 The MORS contributors. [MORS — Measurable Open Roleplay Standard](https://mors-rp.org), CC BY 4.0. Pinned schemas, examples and tests are CC0. Source code is Apache-2.0.
