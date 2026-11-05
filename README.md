# SHO Composer — G1b Research Index Reader candidate

**Draft implementation for [SHO #16](https://github.com/hat47x/sho-composer/issues/16).**
This is a minimal headless, read-only Markdown link index, not a finished
SHO Composer application, writer, editor, or accepted public API.

## Reproduce

Node.js 22 or later:

1. npm ci --ignore-scripts
2. npm test
3. node bin/sho-inspect.cjs inspect plan/research/fixtures/RI-L0-01.md

The lockfile pins **markdown-it 14.3.3**, including its transitive packages.
The actual import's resolved version is checked at runtime. This is a
**candidate parser choice**, not permanent Owner acceptance. The dependency
security gate and potential 14/15 grammar differences are tracked in
[SHO #16](https://github.com/hat47x/sho-composer/issues/16).

## Semantics and boundaries

- The input is read from local Markdown raw bytes, SHA-256 recorded, and
  decoded as strict UTF-8, with BOM presence recorded separately from the raw
  SHA. Only CommonMark markdown-it link_open tokens
  count as links (html=false, linkify=false). Bare URLs and raw HTML anchors
  are **not** claimed to be enumerated.
- Link appearances are separate occurrences. Ordinal and source block line
  are **snapshot-local**, not persistent Source IDs, stable occurrence IDs, or
  exact UTF-8 inline byte spans. List indentation indicates authorial
  grouping, not scholarly citation or ontology.
- The result records actual Parser package/version, preset/options, grammar
  scope and input raw byte digest. Storage revision is **unknown**; identical
  digests cannot rule out an intervening A→B→A edit.
- No network acquisition, MMI, TEI, SUI, Writer, persistent cache,
  automatic parser fallback, or custom Preview is invoked. The size cap
  limits input bytes, but a synchronous parser is **not** a hardened sandbox
  or guaranteed CPU/memory/time limit.
- Unresolved reference candidates are **not evaluated** in this first
  grammar scope. An undefined reference being excluded from link_open is
  not proof that all unresolved references have been diagnosed. See
  [#16 R17-01](https://github.com/hat47x/sho-composer/issues/16).
- The CLI reads at most 2MiB + 1 byte from a regular file, bounding the
  initial read allocation. This is not an atomic filesystem snapshot,
  a concurrent-writer fence, or a CPU/time isolation guarantee.
- A valid zero-link document succeeds with limited coverage. Missing files,
  invalid UTF-8 and excessive input are distinct errors. CLI process success
  is not proof of Preview, OS egress isolation, Owner acceptance or delivery.

## Verification

Tests compare actual Node markdown-it results to the **independently authored**
RI-L0-01.expected.json from fixture-only [Draft #12](https://github.com/hat47x/sho-composer/pull/12).
Do not regenerate this Expected from Reader output. The GitHub Actions
workflow tests Ubuntu and Windows, and must be inspected at the exact commit
before asserting CI PASS. The .gitattributes LF rule applies **only** to
synthetic test fixtures, never to an author's Markdown file.

The fixture-only #12 is this PR's base. Experimental Python CLI #13
and MMI Renderer runner #14 are **not** dependencies. This implementation
does not prove G2 Writer, G3 Storage, G4 Preview, TEI Meaning acceptance,
Paper→Program claims or Benchmark superiority.
