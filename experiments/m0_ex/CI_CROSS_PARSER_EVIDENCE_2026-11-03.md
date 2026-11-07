# 2026-11-03 M0-EX CI evidence: Python regression and independent Node parser parity

**State**: observed green GitHub Actions run for a *test-only spike*, not SHO/TEI/MMI product acceptance.

## Exact observed run

- Repository: hat47x/sho-composer.
- Draft PR: [#13](https://github.com/hat47x/sho-composer/pull/13), stacked on Draft [#12](https://github.com/hat47x/sho-composer/pull/12). Both remain unmerged.
- Commit tested: b119a99f05dc12ebcf29af733cddbe2f858e77b3.
- [GitHub Actions run #41633815416](https://github.com/hat47x/sho-composer/actions/runs/41633815416): **SUCCESS**, job "Python parser and M0 byte-fidelity regression".
- Fixed fixture actual bytes SHA-256: 8868469affb2844f03759b0ea4714dcd1b923342b9aa93f1faa2b3805106548a.
- Python setup: Python 3.13, markdown-it-py==4.2.0.
  - Research fixture / syntax probes: **10/10 PASS** (7 M0 source/parse cases + 3 grammar/render cases).
  - CLI / save-reopen / stale read / partial effect / source fidelity / ABA probes: **20/20 PASS**.
- Node setup: **Node 22.23.4, markdown-it 14.3.3**.
  - Independent Node-only parser fixture probe: **8/8 PASS**.
- Total cases/checks in this limited CI: **30 Python unittest cases + 8 Node assertions**; do not mistake the two frameworks' counts for a single product integration suite.

The Node dependency version **14.3.3** is the exact version recorded under node_modules/markdown-it in the MMI repository's 03_Implement/package-lock.json as inspected on 2026-11-03. This is an **independent package-level comparison with the same version**, not execution through the MMI package/extension. SHO's chosen product parser, VS Code markdown-it profile/plugins, the MMI application code and browser renderer may behave differently.

## What the Node check now demonstrates (and does not)

The [test-only Node source](./probe_node_markdown_it.cjs) checks:
1. Fixed RI-L0-01 with independently authored expected JSON: 5 Link occurrences, 4 distinct hrefs, labels and block lines.
2. Nested ListItem containment and two Link occurrences in one ListItem.
3. Ignoring unresolved reference and fenced pseudo links.
4. Changing a distant reference definition changes an unchanged inline Link's resolved href.
5. Reindenting a child alters parent containment while href sequence stays equal.
6. RI-L0-02 token scope: two Markdown links.
7. HTML enabled/disabled renders 3 vs 2 anchor tags for the same two link tokens.
8. LF/CRLF preserve the same Link occurrence projection while original bytes differ.

**The test compares the external Python and Node libraries against a fixed authored expectation, not against each other as a generated oracle.** Both parser implementations may share spec behaviors or defects, so agreement with this small fixture is not proof of all CommonMark compliance.

## Read-only Index → product acceptance contract

| Gate | Independent observable | Status |
| --- | --- | --- |
| M0-G0 parser/fixture reproducibility | Same fixed document raw SHA, pinned parser packages, expected labels/link count/ancestors, limited renderer difference | **Local and CI test-only observed**; run/commit above |
| M0-G1 Node production configuration | Real SHO/actual MMI invocation using actual parser options/plugins and raw document bytes, explicit extraction scope | **NOT RUN** |
| M0-G2 actual authoring | Real SHO editor/CLI storage Save/Reopen with no-op zero-write and targeted UTF-8 byte-span edit preserving unknown syntax, BOM, mixed newlines | **NOT RUN**; the existing Python file-copy test is not a product Save |
| M0-G3 storage effects | Existing storage's version/fence/ABA protection, crash-safe publish/recovery, multiwriter and partial artifact handling | **NOT RUN**; ABA blind spot deliberately reproduced |
| M0-G4 consumer/UI | Actual dirty buffer vs disk, Preview render/DOM/external loads, late result generation, allowed external AI disclosure | **NOT RUN** |
| M1+ research-to-code | Acquired source bytes + revision/locator, accepted claim/assumption, independent target oracle, plain-text information-matched benchmark | **NOT RUN** |

## Scope and implementation decisions

**Mature, reusable outcome**: RI-L0 fixture, independent link expectations, 30 Python checks and 8 Node checks are executable and CI-observed. The tests now provide a repeatable regression guard for parser selection and source-byte fidelity *at the tested boundary*. The CI file lives only on the unmerged stacked Draft #13 branch.

**Not implied**: stable Document/Occurrence identity, no history-changing ABA, actual source byte span inference from block line maps, complete URL or article discovery, real document Save/no-op, source fetch, AI send, business Meaning, authorization, production CLI and release/Owner acceptance.

Do not introduce a new SHO-specific Host, centralized identity Registry, lossless universal AST, semantic ledger or proprietary Markdown grammar to solve this; first test the existing Node/VSCode/MMI parser and the real editor/storage contracts. The workflow's npm invocation pins the direct parser version but does not use a separate npm lockfile for the probe's transitive dependencies; if this test becomes a release gate, lock the dependency graph or explicitly reuse the product's locked installation.

Evidence provenance:
- Source fixture and expected JSON: Draft #12.
- Python CLI and source-fidelity suite: Draft #13.
- Node probe and test-only GitHub Actions workflow: Draft #13.
- SHO authoring Save, version fence and Owner acceptance: separate gates under #2/#3/#4/#7/#8/#9/#10.
- TEI Source Fidelity is a merged **design document** ([TEI PR #2674](https://github.com/hat47x/tei-platform/pull/2674)); its real Writer tests are not established by this CI.
