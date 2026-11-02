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
