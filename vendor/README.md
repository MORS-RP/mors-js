# Pinned MORS input

The mors directory contains unmodified files from [MORS-RP/mors](https://github.com/MORS-RP/mors/tree/f6e1c43401cc07295e6310c8712f84d085465817) at the revision in MORS_COMMIT. It includes the specification, schema and test trees, the preset example referenced by the fixtures, and upstream licensing files. These files are inputs. Do not format or rewrite them when changing the engine.

Run `sha256sum --check --quiet SHA256SUMS` here to check the pinned files. For an intentional upgrade replace them from the new archive, update the revision and regenerate the manifest with `find mors -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS`. Recheck fixture references, the native Logic table, all runners and the report.

MORS — Measurable Open Roleplay Standard, https://mors-rp.org, CC BY 4.0. See [licensing](mors/LICENSE.md) for the CC0 data and other terms.
