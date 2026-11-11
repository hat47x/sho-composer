# SHO Composer — G1b Research Index Reader（限定機能）

The G1b read-only Research Index CLI is **present on main**, as tracked in
[SHO #16](https://github.com/hat47x/sho-composer/issues/16).
It is a minimal headless Markdown link index, **not** a finished Composer,
Editor, Writer, or broadly accepted public API. Original source bytes are authoritative.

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
  initial read allocation. [Merged PR #22](https://github.com/hat47x/sho-composer/pull/22)
  adds POSIX nonblocking opening before fstat for an observed Linux FIFO case.
  This **does not** establish Windows Named Pipe safety, Workspace-root authorization,
  an atomic filesystem snapshot, a concurrent-writer fence, or CPU/time isolation.
- A valid zero-link document succeeds with limited coverage. Missing files,
  invalid UTF-8 and excessive input are distinct errors. CLI process success
  is not proof of Preview, OS egress isolation, Owner acceptance or delivery.

## Verification

Tests compare actual Node markdown-it results to the **independently authored**
RI-L0-01.expected.json introduced by [merged PR #12](https://github.com/hat47x/sho-composer/pull/12).
Do not regenerate this Expected from Reader output. The GitHub Actions
workflow tests Ubuntu and Windows, and must be inspected at the exact commit
before asserting CI PASS. The .gitattributes LF rule applies **only** to
synthetic test fixtures, never to an author's Markdown file.

## Adjacent capabilities (separate qualifications)

- [Merged PR #23](https://github.com/hat47x/sho-composer/pull/23) places a
  **draft** SHO Compose Skill under `skills/yi-sho-compose/SKILL.md`, with an
  [independent Tool-only comparison plan](evaluations/SHO-SKILL-READER-PILOT-20261108.md).
  Repository presence is **not** proof that an external Harness has installed,
  loaded, invoked, or qualified it.
- [Merged PR #24](https://github.com/hat47x/sho-composer/pull/24)
  adds a test-only **pure UTF-8 byte-span Patch Planner**. The G1b block-line/
  ordinal does not become a precise byte span or stable Occurrence ID.
- [Draft PR #25](https://github.com/hat47x/sho-composer/pull/25) exercises a
  separate **new Working Copy** file, close, reopen and bounded reconciliation.
  It has limited cross-OS CI evidence (W01–20), but is **not** an authorized Editor Save.
  W18 catches some same-bytes Output file swaps, while W19 shows that an
  A→B→A rewrite of the **same output file** remains unobservable using
  SHA + file identity; W20 records unavailable identity as unknown.
  These are test-only Source/Output checks, not a Storage version fence. No-op Copy may write; No-op Save must
  separately demonstrate **zero physical writes**.
- **TEI受理済みモデルの文書Draft消費側**（2026-11-11、branch
  `feat/tei-document-draft-core-20261111`）。`tei model document-draft` が作る
  派生Projectionを `src/document-draft.cjs` で開き、`bin/sho-doc.cjs` の
  `open` / `save` / `resume` で編集・保存・再開する。契約の正本はTEI repository の
  [TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md)
  に置き、このrepositoryには複製しない。**保存はTEIモデルへの取込み成功でも
  Accepted Meaningの更新成功でもない**。生成Occurrenceはマーカーで囲み、著者領域と
  分離する。著者が生成領域を編集した場合は `authorEditedGeneratedBlock` として
  報告し、修復しない。引用OccurrenceはSource identity・Revisionを記録するだけで、
  取得・検証・relinkはしない（`recorded-not-resolved`）。17の独立試験と、TEI実CLIとの
  相互実証（合成Workspace・同一端末）がある。TEI Studioからの実組込みは未実証。
- `src/g2-document.cjs` は保存の中核（raw byte忠実・BOM/EOL/未知構文の保存・
  競合検出時の上書き拒除・readback検証）で、上記Draft消費側と今後のEditorが共有する。
  作業領域に未commitで存在していたファイルを引き継いだもの。独立したEditor保存の
  受入（[SHO #4](https://github.com/hat47x/sho-composer/issues/4)）は別資格。
- [Draft PR #27](https://github.com/hat47x/sho-composer/pull/27)
  confirms a **private SHO-owned K1R CI** can read four actual public
  synthetic TEI Markdown files at fixed pins, with raw-byte and parser-scope
  receipts. This is **not** OKF format conformance, reference acquisition,
  a selected shared Plugin call, two-Consumer K2, or Owner meaning acceptance.
- SUI→SHO [PR #21](https://github.com/hat47x/sho-composer/pull/21)
  is merged for fixed-fixture tests; the actual Producer→same-file→CLI **H1**
  was **SKIPPED** in recorded ordinary CI. SUI projection byte equality is not
  Source identity, TEI Meaning, or an external delivery receipt.
- [SHO #20](https://github.com/hat47x/sho-composer/issues/20) treats
  external storage/transport Providers as **optional future integrations**,
  never a requirement for local Markdown read/edit. [TEI #3394](https://github.com/hat47x/tei-platform/issues/3394)
  separately tracks REA Observation → TEI Source Candidate/Acceptance → SHO
  document projection. Neither external route is a current CLI capability.

The old Python CLI #13 and MMI Renderer runner #14 were experimental, not
product Reader dependencies. None of these results proves G2-W2 Editor Save,
G3 Storage, G4 Studio Consumer, TEI meaning, Paper→Program, or delivery.
