# SHO Composer — G1b Research Index Reader（限定機能）

The G1b read-only Research Index CLI is **present on main**, as tracked in
[SHO #16](https://github.com/hat47x/sho-composer/issues/16).
It is a minimal headless Markdown link index, **not** a finished Composer,
Editor, Writer, or broadly accepted public API. Original source bytes are authoritative.

## G2 authoring candidate (one document, raw bytes)

A **first, narrow G2 slice** is on this branch: `src/g2-document.cjs`,
`src/g2-references.cjs` and `bin/sho-edit.cjs` open **one** local Markdown
document, keep the author's raw bytes as the editing source of truth, save it,
close it and reopen it. See
[plan/design/SHO_G2_W2_DOCUMENT_SESSION_MIN_2026-11.md](plan/design/SHO_G2_W2_DOCUMENT_SESSION_MIN_2026-11.md).

```bash
node bin/sho-edit.cjs open note.md
node bin/sho-edit.cjs replace note.md --old "旧" --new "新"
node bin/sho-edit.cjs noop note.md
node bin/sho-edit.cjs references note.md --root .
node bin/sho-edit.cjs acquire note.md --ordinal 1 --root .
node bin/sho-edit.cjs verify note.md --expect-sha <hex>
```

What this demonstrates, and what it does **not**:

- Markdown raw bytes stay authoritative. Incomplete Markdown, undefined
  references, BOM, CRLF/LF/CR mixes, unknown fences, HTML comments and a
  missing final newline survive a save byte-for-byte. Nothing is reformatted,
  completed or regenerated on the editing path.
- A no-change save performs **zero physical writes** (no write open, no
  temporary file, no rename).
- Disk revision, the in-edit dirty buffer and the post-save revision are kept
  apart, and `revision` stays `'unknown'` because no Storage version/fence/CAS
  exists yet.
- An external editor's concurrent change is detected before publication and
  the save is **refused without writing**; A→B→A on the same inode is still
  undetectable and is not claimed as unchanged history.
- A failed save never silently rolls back: partial candidates are reported as
  `needs-reconciliation` with their retained path.
- References keep intended source, nominal resolved target, fetched bytes,
  declared/observed fingerprints and review currency in separate fields.
  Acquisition is **explicit and bounded only**; heavy sources (Excel, PDF, web
  pages) are stubs that never expand while editing, and a lost reference never
  blocks saving the working document.

This is **not** an Editor host, a Storage transaction, an atomic/durable
publish guarantee, crash recovery, a reference resolver for MMI/TEI/OKF, an
external delivery path, or Owner acceptance. TEI Studio integration and
external AI connections are deliberately **not** part of this slice
([SHO #19](https://github.com/hat47x/sho-composer/issues/19),
[SHO #20](https://github.com/hat47x/sho-composer/issues/20)).

The Ubuntu and Windows CI jobs for this slice pass with zero failures at the
recorded commit (Reader regression 21/22 and 20/22 pass with OS-specific
skips, document session 20/20 and 19/20, reference register 13/13, authoring
CLI 14/14 on Ubuntu and 13/14 on Windows, where the single skip is the
conditional `dev/ino` case C11). A green job is **not** product acceptance or
Owner approval.

### Shared editing core (SHO #19, integration candidate)

The headless document session is the starting point for both SHO and the
future TEI Studio editor. It is not a second semantic model or TEI Source
Writer. The following are local module interfaces, not a frozen plugin ABI:

| Interface | Responsibility |
| --- | --- |
| `captureEditBuffer()` / `checkEditBufferBasis()` | Exact buffer bytes and snapshot-local session/generation/digest; discard delayed results from older edits, even after an undo to identical bytes. |
| `applyCapturedEdit()` | Explicit raw fragment edit after checking the same basis and expected bytes. |
| `undo()` / `redo()` / `getEditHistoryState()` | Shared local history across editing surfaces and verified saves; bounded changed-fragment payload (provisional 128 operations / 4 MiB). |
| `inspectFences(raw, options)` | Read-only discovery and exact byte ranges for supported top-level, unindented, explicitly closed CommonMark fences. |
| `planFenceBodyEdit()` / `applyFenceBodyEdit()` | Constrain a patch to the chosen fence body, recheck its structure and current buffer before applying. No implicit disk write. |

A verified save updates the comparison base without advancing the buffer
generation or clearing the undo history. A failed or unverified publication
does not advance that base. Undo/redo creates a new generation and computes
dirty state relative to the last verified save. UTF-16 editor positions
must be nonnegative and must not split a scalar; replacement text must have
an exact UTF-8 representation. No automatic text normalization is performed.

The optional `frontmatter: 'envelope'` profile recognizes only exact
column-zero `---` delimiters and excludes the header from fence mapping.
This is not YAML interpretation or OKF conformance. The default profile
does not infer the meaning of an ambiguous initial delimiter. Unsupported
fences, metadata and incomplete documents remain editable as raw source.

The fence consumer checks structure, not language/role authority.
The info string alone never authorizes specialized editing or execution.
The caller must separately resolve the selected plugin implementation,
role, model and dependencies through TEI's existing contracts. The test-only
typed adapter in F12 is not that resolver. A patch in a working buffer is
not a formal change to TEI's authoritative model; the TEI Review/Accept and
rebuild path remains with [TEI #4583](https://github.com/hat47x/tei-platform/issues/4583).
No GUI, IME integration, multi-document transaction, durable history,
external-writer fence, or plugin execution is established by these APIs.

Verification: `npm ci --ignore-scripts`, `npm test`; D02a–c, D15a–b,
D21–31 and F01–12 cover the corresponding local operations and refusals.
See [PR #53](https://github.com/hat47x/sho-composer/pull/53) for commit-specific
CI evidence and the limits of this candidate. Earlier green runs do not
qualify a later HEAD.

### Continuing the work

The ordered execution tickets for the remaining G2-W2 items (Root/Grant
authorization, candidate recovery, relative-link preflight, Occurrence
identity), G3 Storage (version fence, atomic publish, Vault) and the Editor
host are in
[plan/design/SHO_G2_NEXT_EXECUTION_TICKETS_2026-11.md](plan/design/SHO_G2_NEXT_EXECUTION_TICKETS_2026-11.md),
each with its independent expected result, required evidence and stop line.

Implemented since the first slice (see the ticket document for the exact
expected results):

- **A-01 root authorization** (`src/g2-authorization.cjs`):
  `--root <dir>` / `openDocument({ authorizedRoot })` resolves the root and
  the document through their real paths, refuses an outside-root open, and
  re-checks the grant immediately before any outcome is reported — a symlinked
  parent swap becomes `conflict/resolved-path-changed` with zero writes. This
  is a refusal check, **not** an OS permission model. The Grant is optional by
  default (Owner-proxy decision, 2026-11-11); a caller that needs the hard
  guarantee passes `--require-root` / `requireAuthorizedRoot`, which refuses to
  open at all without a named root (`authorization-missing`). Every receipt
  states `authorizedRootProvided` and `authorizationRequired`.
- **A-02 candidate recovery** (`src/g2-recovery.cjs`, `sho-edit recover`):
  the temporary file a failed save leaves behind can be inspected, adopted to
  a **new** path (never over an existing file, never over the source) or
  discarded with an explicit `--confirm`. Nothing happens automatically.
- **A-03 Save As link preflight** (`src/g2-relocation.cjs`,
  `sho-edit relocate`): the same raw bytes moved to another directory report
  which relative links would resolve elsewhere. No target is opened, no link
  is repaired, and document identity/review/OKF ids are not transferred.
- **B-01 conditional save** (`src/g2-storage.cjs`): observe a composite
  revision token and answer exactly one of `saved` / `conflict` /
  `indeterminate`; an unknown revision never writes. The token is a
  **composite observation, not a fence**.
- **B-02 publication limits** (`test/g2-durability.test.cjs`): each
  interruption stage is fixed as a measurement, including
  `published-readback-failed` after the rename, and durability is never
  claimed.

The Occurrence / Document Identity decision is proposed, not implemented: see
[plan/design/ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md](plan/design/ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md).

The other items that were waiting for an Owner decision are recorded as
**Owner-proxy decisions** (the Owner asked for them to be decided on their
behalf; they are not the Owner's own acceptance) in
[plan/design/SHO_G2_OWNER_PROXY_DECISIONS_2026-11.md](plan/design/SHO_G2_OWNER_PROXY_DECISIONS_2026-11.md).
In short: the Grant stays optional with a `--require-root` escape hatch; no
persistent Occurrence/Document ID is issued; the temporary candidate keeps its
current name and directory; the composite revision token is accepted but is
never called a fence; and there is no autosave (an explicit draft save is the
escape hatch). Editor technology and benchmark thresholds are deliberately
**not** decided — they need measurement first, so only the decision procedure
is fixed.

Fault injection for the CLI is available without touching product code:

```bash
SHO_TEST_HOOK=conflict-content SHO_TEST_TARGET=$PWD/note.md \
  node --require test/helpers/cli-io-hook.cjs bin/sho-edit.cjs replace note.md \
  --old "旧" --new "新"
```

## G3 SUI round trip (candidate, no AI required)

The first SHO ↔ [SUI Sensemaking](https://github.com/hat47x/sui-sensemaking)
round trip is on main. A Markdown selection in SHO becomes a closed handoff
envelope (`sho.sui.selection/v1`), SUI turns it into a structure draft and a
loss-bearing Markdown outline candidate (`sui.sho.outline-candidate/v1`), and
SHO receives that candidate as a **separate draft** or as an **explicit patch**
after the author has seen the difference. Nothing is applied automatically.
SHO's writing, saving and reopening keep working with SUI absent, offline or
with AI turned off, and no network call exists in either direction.

- `src/sui-handoff-common.cjs`, `src/sui-selection.cjs` and
  `src/sui-candidate.cjs` hold the envelope contracts, the closed disclosure
  scope and the adoption rules. The candidate payload is re-hashed instead of
  trusted, a non-empty loss manifest is required, and a candidate built from an
  older document revision is refused with **no write**.
- `scripts/sui-sho-roundtrip-p0.cjs` runs one real round trip between the two
  checkouts into a single ephemeral directory and prints a JSON receipt.
  `test/sui-roundtrip.test.cjs` is the same attempt as an opt-in test that
  **skips** in ordinary CI, and the runbook is
  [docs/sui-sho-roundtrip-trial-2026-11.md](docs/sui-sho-roundtrip-trial-2026-11.md).

What this does **not** establish: SUI's undisclosed cards, island titles, hold
state and source references are never reconstructed on the SHO side. The loss
manifest states what a projection cannot carry — Canvas coordinates, the
candidate tree, multiple island membership, non-hierarchical relations,
contradictions, holds, unresolved items and unverified sources — instead of
flattening them into parent-child headings. `revision` stays `'unknown'`, so an
A→B→A rewrite of the source document is undetectable and is reported as such.
Product UI, external delivery, Owner meaning acceptance and the TEI connection
are **not** part of this slice
([SHO #19](https://github.com/hat47x/sho-composer/issues/19),
[#31](https://github.com/hat47x/sho-composer/issues/31),
[#32](https://github.com/hat47x/sho-composer/issues/32),
[#33](https://github.com/hat47x/sho-composer/issues/33)).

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
- **TEI受理済みモデルの文書Draft消費側**（2026-11-11）。`tei model document-draft`
  が作る派生Projectionを `src/document-draft.cjs` で開き、`bin/sho-doc.cjs` の
  `open` / `save` / `resume` で編集・保存・再開する。保存の中核は上記G2 sliceの
  `src/g2-document.cjs` をそのまま再利用する（第二実装を作らない）。契約の正本はTEI
  repository の
  [TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md)
  に置き、このrepositoryには複製しない。**保存はTEIモデルへの取込み成功でも
  Accepted Meaningの更新成功でもない**（Receiptは`claims.teiModelIngested: false`を
  常設で持つ）。生成Occurrenceは`<!-- sho:occurrence ... -->`マーカーで囲み、著者領域と
  分離する。著者が生成領域を編集した場合は `authorEditedGeneratedBlock` として
  報告し、修復しない。Occurrence全体の削除は文書冒頭のマーカー一覧で検出する。
  引用OccurrenceはSource identity・Revision・rangeを**記録**するだけで、取得・検証・
  relinkはしない（`recorded-not-resolved`）。これは `src/g2-references.cjs` の
  引用Register（意図したSource・名目解決先・取得byte・宣言/観測fingerprint・Review
  現在性を別欄で持つ）とは別のモードであり、Registerの代替ではない。
  17の独立試験と、TEI実CLIとの相互実証（合成Workspace・同一端末）がある。
  TEI Studioからの実組込みは未実証で、現状の部品境界はCLIのみ。
- **部品境界（起動契約）**：[docs/sho-doc-component-boundary-2026-11.md](docs/sho-doc-component-boundary-2026-11.md)。副命令・Receiptの必須キー・Occurrence statusの閉集合・常にfalseのclaimsを固定する。TEI repositoryの相互CIがこの文字集合に依存する。
- **ローカル相互ランナー**：`node scripts/tei-sho-draft-roundtrip-p0.cjs --tei <TEI-checkout絶対Path>`。実CLIのdraft生成→本repoのopen/save/resume→実CLIのreconcileを一括実行する。引数省略・相対Pathでは実行しない。`test/tei-sho-roundtrip.test.cjs` は同一経路のopt-in試験で、**通常CIはskip**。これは**CI上の相互実装ではない**（CI側はTEI repositoryがpinしたSHAで持つ）。
- **入出力契約試験**：`test/sho-doc-cli-contract.test.cjs`。副命令名・flag名・Receiptの必須キー・Occurrence status enum・終了コードを固定する。破壊的変更はここで落ちる。
- [Draft PR #27](https://github.com/hat47x/sho-composer/pull/27)
  confirms a **private SHO-owned K1R CI** can read four actual public
  synthetic TEI Markdown files at fixed pins, with raw-byte and parser-scope
  receipts. This is **not** OKF format conformance, reference acquisition,
  a selected shared Plugin call, two-Consumer K2, or Owner meaning acceptance.
- SUI→SHO [PR #21](https://github.com/hat47x/sho-composer/pull/21)
  is merged for fixed-fixture tests; the actual Producer→same-file→CLI **H1**
  was **SKIPPED** in recorded ordinary CI. SUI projection byte equality is not
  Source identity, TEI Meaning, or an external delivery receipt.
- The reverse direction, **SHO→SUI→SHO**, is covered by the G3 round trip
  above. Its opt-in test is skipped in ordinary CI, so a green job is not
  evidence that the cross-repository attempt ran.
- [SHO #20](https://github.com/hat47x/sho-composer/issues/20) treats
  external storage/transport Providers as **optional future integrations**,
  never a requirement for local Markdown read/edit. [TEI #3394](https://github.com/hat47x/tei-platform/issues/3394)
  separately tracks REA Observation → TEI Source Candidate/Acceptance → SHO
  document projection. Neither external route is a current CLI capability.

The SUI→SHO cross-product orchestration's **machine-readable claim ceiling** is recorded in
[docs/handoff-cross-product-claim-ceiling-2026-11-12.md](docs/handoff-cross-product-claim-ceiling-2026-11-12.md).
Changing a harness label on the same SHO CLI is not a second Agent Session;
TEI Catalog citation is not independent TEI Source/Target resolution. The
independent claim-ceiling tests run in the standard Ubuntu/Windows Handoff CI;
the actual cross-repository Producer→Consumer trial remains opt-in and NOT RUN
by that CI. Historical Handoff Receipt bytes and the pinned SUI input are unchanged.

The old Python CLI #13 and MMI Renderer runner #14 were experimental, not
product Reader dependencies. None of these results proves G2-W2 Editor Save,
G3 Storage, G4 Studio Consumer, TEI meaning, Paper→Program, or delivery.
