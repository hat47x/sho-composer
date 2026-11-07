# M0-EX Python CLI spike: verified file bytes and bounded outcomes

- Date: 2026-11-03 JST
- Scope: **test-only/offline Python spike**, not SHO product or official CLI acceptance.
- Repository: hat47x/sho-composer, stacked Draft PR #13 based on Draft #12.
- Runtime for independent execution: Python 3.13.5; markdown-it-py 4.2.0.
- Command from reconstructed repository root: python -m unittest discover -s experiments/m0_ex -p 'test_*.py' -v
- Result: **15 tests run, 15 PASS**, 0 errors, 0 failures (last observed in 2.738 seconds).
- Evidence method: GitHub source contents were fetched through the connected GitHub tool, written byte-identically to an independent local environment, and verified with git hash-object before executing. This does **not** constitute a GitHub Actions run.

## Git blob and input identity

| Path | Verified Git blob SHA |
| --- | --- |
| experiments/m0_ex/cli.py | 64c33b852b3afc41fda9c4a29fb3368eaea74c4e |
| experiments/m0_ex/test_cli.py | af97757665b0f85d08be25bfac7301d7b066c728 |
| plan/research/fixtures/RI-L0-01.md (owned by Draft #12) | 84b92dc7fc8e3a7e7ae77fa10ebe22df8f975590 |

RI-L0-01 actual raw-byte SHA-256:
8868469affb2844f03759b0ea4714dcd1b923342b9aa93f1faa2b3805106548a

The first 13 tests were executed on **exactly the existing PR #13 GitHub blob bytes**. The additional two tests were run after adding and verifying the new CLI/test blobs listed above, then those bytes were uploaded to PR #13 and the returned Git blob hashes matched.

## Distinct scenarios and observed outcomes

- Read-only inspect: 5 Markdown Link occurrences, 4 distinct href candidates, nested ListItem containment, author heading and labels.
- Source revision to a separate file: source bytes unchanged, output reread, wrong input digest/line rejected, existing output not overwritten.
- Reference definition and indentation changes: actual parsed href/parent can change even with unchanged link count.
- Source drift **before** output creation: deterministic injected change, no output, InputConflict.
- Source drift **after** a newly reopened output: output retained, exit 3, reconciliationRequired=true.
- **Injected partial output write**: first 13 bytes persisted, synthetic OSError triggered; old implementation returned generic exit 2 with no side-effect detail. Updated code returns **exit 4**, workingCopyMayExist=true, reconciliationRequired=true, workingCopyPath.
- **Injected source recheck I/O failure after publication**: output exists, source validation unknown; updated code returns **exit 4** and preserves path/status.

These are deterministic injected failures; they do **not** prove atomic cross-process CAS or durable publication.

## Correctness and evidence boundaries

- An exit 0 establishes only the documented local observation, **not** Source immutability after return or OS-level durability.
- An exit 4 means possible partial publication: do not delete the retained output automatically, and do not interpret a retry as the original operation having had no effect.
- Exit 2 is not a universal no-effect certification: the host filesystem and unexpected open/creation failure modes need separate evaluation.
- The socket-blocked parser test does not cover Browser preview, HTTP image/CSS loads, external AI transmission, or other processes.
- Source snapshots, parser grammar, rendered links, actually retrieved source bytes, TEI accepted meaning and independent Oracle results are distinct.

**NOT RUN**: GitHub CI, Node markdown-it parity, SHO CLI/GUI/VS Code, durable Occurrence ID, actual concurrent-process/ABA cases, power loss, fsync/atomic rename recovery, MMI C-01/T2, TEI model acceptance, external AI/Research Slice, paper-to-code, benchmark against plain text, Owner acceptance.

## Handoff

- SHO #1: M0-EX roadmap must distinguish input validation, output publication, partial effect, source recheck, and product acceptance.
- SHO #3: experimental CLI typed outcomes are evidence candidates, not a published CLI API.
- SHO #4: product Save/Reopen/recovery and explicit working-copy reconciliation, with stable Occurrence and conflict handling, remain separate.
- SHO #7: CommonMark grammar/index scope remains independent of save status.
- SHO #9: incremental-vs-full and total-effort benchmark must record failed/partial operations rather than count only successful commands.
- Draft #11 owns the separate published synthetic paper→design→code pilot; Draft #12 owns the Markdown fixture/Oracle; Draft #13 owns the test-only CLI spike.

No production Host/Registry, second document SSOT, second evidence store, or academic citation semantics are introduced.


## 2026-11-03 additional independent negative probes: source identity / ABA

Two further test-only cases were added to the previously verified 15-test suite:

- **Same bytes, different locations**: two distinct files with byte-identical Markdown produce identical content-only inspect(raw) projections and identical SHA-256, demonstrating that the current prototype does **not** establish the original document/location/Occurrence identity. A separate Source/Document reference is needed by consumers.
- **A→B→A history**: a deterministic injected concurrent actor rewrites the source to different bytes B and then restores A just before the final reread. The spike returns a locally successful result (sourceLeftUnchanged=true) because its two read checkpoints observed A, even though a real intervening write occurred. This **exposes a known limitation**, not a successful ABA-prevention feature. A versioned storage/fence is needed if a consumer requires no-intervening-write assurance.

**Actual local command run** (same command as above): **17/17 unittest PASS**, 0 failures/0 errors, 2.898 sec on Python 3.13.5 / markdown-it-py 4.2.0. The exact test_cli.py bytes used for this run have Git blob SHA 3f88881c0cb7f192253467f46e28b2e96e228304, identical to the GitHub branch after update. CLI and fixed fixture remain at blob SHAs 64c33b852b3afc41fda9c4a29fb3368eaea74c4e and 84b92dc7fc8e3a7e7ae77fa10ebe22df8f975590. The command was run in a local reconstructed directory, **not** by GitHub CI.

The [M0 consumer handoff matrix](./M0_SNAPSHOT_SOURCE_IDENTITY_AND_ABA_HANDOFF_2026-11-03.md) specifies identity, parser/source snapshots, output effects, and future M0 acceptance without promoting this Python spike to the SHO product. **Source identity, absence of ABA and cross-process atomicity are explicitly NOT demonstrated**.
