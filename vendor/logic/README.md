# Pinned Logic build

This is the Apache-2.0 npm package `@mors-rp/logic@0.1.0` built from [MORS-RP/mors-logic-rs at 183ea7bb57242453ad7fe89cf9fd794518d75c63](https://github.com/MORS-RP/mors-logic-rs/tree/183ea7bb57242453ad7fe89cf9fd794518d75c63) with Rust 1.100.1, wasm-bindgen 0.2.130 and npm 11.19.1. It contains the JS bindings, declarations, WASM, README, package metadata and license. No registry or cross-repository token is needed in CI.

For a new pin, build and test the desired revision in the Logic repository as described in its README. Run `npm pack` in its logic directory and copy the resulting archive here. Replace the old archive and update this source link. From the engine root run `node scripts/pin-logic.mjs`, then `npm ci`, `npm run build`, `npm test`, `npm run test:packages` and `npm run browser`. Commit the updated checksums and lockfile alongside the new archive.

The engine's package.json uses an exact version so that its own tarball can be installed together with Logic or from a registry once released. Only the development lockfile resolves that version to the local archive. Neither package is automatically published.
