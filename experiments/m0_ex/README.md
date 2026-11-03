# M0-EX offline Research Index experiment

**Status: experiment only, not the SHO CLI product and not an accepted public API.**
This prototype gives #1 M0-EX an executable, falsifiable first slice while
the product runtime, GUI, durable Occurrence IDs and MMI/TEI integration remain undecided.

## Fixed input and expected scope

This **stacked branch is based on the pending Draft PR #12**, which owns
the source fixture at plan/research/fixtures/RI-L0-01.md and its independent
expectation JSON. It is intentionally not an isolated PR against main.

The fixture has **5 Markdown Link occurrences, 4 distinct href candidates**.
The index is limited to markdown-it-py's parsed link_open tokens under a named
parser preset. It **does not claim** to enumerate raw HTML anchors, bare URLs,
rendered hyperlinks, web resources, or all scientific citations. A Link occurrence
is not a verified paper identity, a DOI, an acquired paper, or an accepted fact.
List-item containment is an organizing relation, not an academic citation claim.

## Run locally

Requires Python 3.10+ and **markdown-it-py==4.2.0** installed in the caller's
environment. These commands are run from the repository root:

    python -m experiments.m0_ex.cli inspect --input plan/research/fixtures/RI-L0-01.md
    python -m unittest discover -s experiments/m0_ex -p 'test_*.py' -v

The inspect output reports exact source SHA-256, parser version/profile,
Link occurrences with **block-start lines only**, distinct href candidates,
and explicit unassessed coverage. It does not open a URL or invoke a model.
Block line numbers are **not** precise inline source byte spans or durable IDs.

To create a **new working document**, not overwrite the fixed source:

    python -m experiments.m0_ex.cli revise-line \
      --input plan/research/fixtures/RI-L0-01.md \
      --output /tmp/ri-l0-working.md \
      --expected-sha256 8868469affb2844f03759b0ea4714dcd1b923342b9aa93f1faa2b3805106548a \
      --line 6 \
      --expected-line '  - [論文A](https://example.org/a) — 別の観点から再掲' \
      --replacement-line '  - [論文A](https://example.org/a) — 評価視点のメモ'

The command refuses a stale source digest, a changed selected line, an
existing output file, or an in-place overwrite. It preserves untouched
source bytes and the selected line's newline, saves to a distinct file and
reopens that file for a byte comparison.

**Concurrency and partial-effect limitation:** the initial spike had only
an optimistic base digest check before creating a working file. A concurrently
changed source could therefore produce an output while the command still
exited successfully with `sourceLeftUnchanged=false`. The current *test-only*
spike now rereads the source **before** publishing the output and **after**
reopening it. If a source change is observed before publication, exit 2
(`InputConflict`) leaves no output. If it is observed after publication,
exit 3 (`SourceChangedAfterPublication`) reports
`workingCopyCreated=true`, `reconciliationRequired=true`, and the
published path/detected source digest. The output is retained rather than
silently deleted or called a successful accepted revision.

**These are bounded observations, NOT an atomic cross-process CAS.**
A source can still change between checks (including ABA changes), and
the file is currently created via an exclusive open/write rather than a
fully crash-safe staged/atomic publication protocol. An I/O failure may
leave a partial output. Real concurrent writers, durable flush/recovery,
locking, conflict UI, Undo, editor dirty buffers and persistent Occurrence
identity remain **NOT RUN** for SHO product acceptance.

## Evidence and explicit non-evidence

Local observation (2026-11-03 JST): 10 of 10 Python unittest cases PASS,
including subprocess CLI inspect, actual CLI revision/reopen and stale rejection,
stale-SHA refusal despite equal Link counts, no output overwrite, reference
definition change outside the Inline Link, parent reindent while URL list is
unchanged, and inspect without a Python socket connection. This is
**not** GitHub CI, SHO Node/VS Code/GUI, MMI G0-0/G2, AI paper-to-code,
external egress isolation, or accepted TEI meaning.

The tests use RI-L0-01 from Draft #12 as a *pre-fixed source*. They may
not derive their expected counts from the same implementation under test.

## Handoff and ownership

- [#7](https://github.com/hat47x/sho-composer/issues/7): Research Index grammar / explicit coverage.
- [#3](https://github.com/hat47x/sho-composer/issues/3): actual CLI product, input snapshots, stale-result and cache policy.
- [#4](https://github.com/hat47x/sho-composer/issues/4): real document persistence, Occurrence edit/relink/undo/recovery.
- [#2](https://github.com/hat47x/sho-composer/issues/2): editor dirty buffers and preview consumption version.
- [#8](https://github.com/hat47x/sho-composer/issues/8): purpose-relative Research Slice and paper-to-code.
- [#9](https://github.com/hat47x/sho-composer/issues/9): information-matched plain-text comparison and holdout evaluation.
- [Draft #11](https://github.com/hat47x/sho-composer/pull/11): separate synthetic claim/design/oracle pilot.
- [Draft #12](https://github.com/hat47x/sho-composer/pull/12): shared fixed Markdown fixtures, expected data and Python parser probes.

Next meaningful product evidence is a **Node markdown-it / MMI-compatible**
consumer reading the **actual Markdown bytes**, followed by a separate
SHO Save/Reopen and editor-to-consumer test. Do not silently adopt this
temporary Python implementation as the SHO product language or a second
source-of-truth implementation.

## Deterministic source-drift regression cases

The new unit cases instrument `Path.read_bytes` to modify the fixture
source on its second read (before creating the output) and on its third
read (after publishing a new working copy). They require two different
outcomes: **no new output** for the first case and **explicit partial
publication** for the second. An additional unit checks the CLI's
exit-3/error-JSON mapping.

The 10 previously reported unittest passes are a historical local
observation, not a claim that the modified GitHub branch has already
passed the full suite. A separate minimal local reproduction of the
new file-I/O branch returned **2/2 PASS**, but that reproduction is **not**
the same as executing the complete PR #13 GitHub files. The branch's
updated 13-test suite and external CI must be run and recorded separately
before extending the acceptance claim.

## 2026-11-03: publication and source-recheck failure outcomes (test-only)

| Exit | Observed branch | Working-copy interpretation |
| --- | --- | --- |
| 0 | Output reopened byte-identically and source reread unchanged | Narrow observed success, not a cross-process CAS |
| 2 | Input conflict or existing output is rejected | No working copy is intentionally published on these paths |
| 3 | Working copy reopened, then source reread detects change | Output retained; reconcile against changed source |
| 4 | I/O error **after output file was opened** or on final source reread | Output may exist or be partial; reconcile before retry |

Exit 4 returns JSON fields workingCopyPath, workingCopyMayExist=true,
reconciliationRequired=true, effectStatus=partial_or_unknown. A simulated
write failure after 13 bytes formerly returned generic exit 2 despite a
partial file. A post-publication source read failure also previously returned
exit 2 even though the new file had been written. Both now return exit 4.

**Local independent verification**: Python 3.13.5 / markdown-it-py 4.2.0,
15/15 unittest PASS. The local CLI/test/RI-L0-01 fixture have Git blob IDs
64c33b852b3afc41fda9c4a29fb3368eaea74c4e,
af97757665b0f85d08be25bfac7301d7b066c728, and
84b92dc7fc8e3a7e7ae77fa10ebe22df8f975590, matching GitHub files.
A verification evidence note is added separately. This is NOT GitHub CI,
SHO product tests, Node/VSCode, crash safety, or Owner acceptance.

**Known limits**: The output can be left partially written, and even exit 0
does not provide an atomic source-and-output transaction. OS-level crashes,
ABA updates, write failure during exclusive open, fsync/rename durability,
cross-process locking, symlink/path races, and post-return source changes are
NOT RUN. The next product gate must define staged atomic publication plus
recovery and durable evidence; no specialized SHO Host or second ledger is
implied by this exploratory Python status contract.


## Local negative findings: same-content identity and ABA (17/17 test-only)

[Source identity / ABA acceptance matrix](./M0_SNAPSHOT_SOURCE_IDENTITY_AND_ABA_HANDOFF_2026-11-03.md) and [verification evidence](./VERIFICATION_2026-11-03.md) record two additional injected cases:

- Two **different** source files containing **identical Markdown bytes** produce identical content-only index JSON and SHA-256. They are not necessarily the same document, paper/source identity, document occurrence, permission or review target.
- If another writer changes the source A→B→A between the two reads, the current digest-only spike reports local success despite an intervening write. This proves the reread/digest protocol is **not** a history-based concurrency fence. The test deliberately expects that limitation; it does not implement an ABA fix.

Local Python 3.13.5 / markdown-it-py 4.2.0 verification: **17/17 PASS**, current test_cli.py Git blob 3f88881c0cb7f192253467f46e28b2e96e228304. External CI and real SHO product tests remain NOT RUN. Product owner must choose an existing versioned store/fence or express unknown when claiming no intervening change; do not introduce a new mandatory Host, Registry or second ledger by default.


## 2026-11-03 authoring source byte fidelity (TEI Source Fidelity handoff)

The [source-fidelity handoff matrix](./M0_SOURCE_FIDELITY_HANDOFF_2026-11-03.md) cross-references the TEI Source Fidelity design merged in PR #2674, and adds three independent M0 test-only examples in test_cli.py:

1. A BOM + mixed CRLF/LF + HTML comment + tilde-fenced Graphviz + duplicate URL + trailing tab + no-final-newline source; one authored memo is changed and the resulting bytes must equal exactly one intended source-fragment substitution. All other bytes and the original file remain unchanged.
2. CRLF and LF versions have equivalent parsed link occurrences but different source digests; index value equivalence is not source-byte equivalence or permission to reserialize the document.
3. The spike's explicit revise-line working-copy operation creates a **new file even when replacement text is equal**. This is deliberately distinguished from a future SHO product no-op Save, which must avoid an unnecessary write (TEI SF-L1): the spike does not implement or verify product Save.

Local **targeted reproduction of these 3 new cases: 3/3 PASS** (Python 3.13.5, markdown-it-py 4.2.0), with the CLI module reconstructed byte-identically and verified against Git blob SHA 64c33b852b3afc41fda9c4a29fb3368eaea74c4e. The prior **17/17** applies only to the previous branch state. **The updated full 20-test suite and CI are NOT RUN**; do not combine separate observations into a single full-suite claim.

Node/SHO Editor actual Save/Reopen, zero-write no-op Save, precise inline byte spans, formatter isolation, full source preservation under document transforms, durable publication/recovery, and source version fencing remain separate product acceptance gates. No new universal lossless AST, Source registry or Document store is established.


## 2026-11-03 GitHub Actions observation supersedes older NOT RUN statements for this test-only branch

The historical sections above accurately describe earlier local-only observations (10, 13, 15, 17 cases and targeted 3/3). A [new GitHub Actions job #41633815416](https://github.com/hat47x/sho-composer/actions/runs/41633815416) ran at commit b119a99f05dc12ebcf29af733cddbe2f858e77b3 and **passed 10/10 independent Python parser probes, all 20/20 M0 Python CLI tests, and 8/8 independent Node markdown-it 14.3.3 assertions**. Thus, **the previously unrun full 20-test suite is now CI-executed** for that commit; do not keep describing those 20 tests as unexecuted without that historical qualification. See [version-pinned evidence and gate table](./CI_CROSS_PARSER_EVIDENCE_2026-11-03.md).

The Node probe uses the same markdown-it package version as the observed MMI npm lockfile, but does not call the MMI extension or its exact parser plugins. This is **not** a SHO product-acceptance run, MMI G0-0, VS Code/Browser DOM/SourceWriter/AI integration, durable save/recovery, or Owner meaning acceptance. The branch is a stacked **Draft, unmerged**.
