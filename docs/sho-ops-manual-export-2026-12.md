# 手順書を TEI の運用手順書形式へ書き出す（`bin/sho-ops-manual-export.cjs`）

SHO の手順書を、TEI の `tei operations-manual` が読む `*.ops.md` 形式へ書き出す。
TEI 側の設計は TEI リポジトリの `plan/design/OPERATION_MANUAL_AS_KNOWLEDGE_ASSET_2026-12.md`（[TEI #7965](https://github.com/hat47x/tei-platform/issues/7965)）。

## 何をするか

```bash
node bin/sho-ops-manual-export.cjs <runbook.md> [--verified-at <date>] [--out <path>] [--receipt <path>]
```

- 入力の Markdown を読み、frontmatter（`manual`・`title`・`status`・`verified-by`、任意の `verified-at`）と、節ごとの `tei-ops-step` 表を書く。
- 節（`## `）ごとに**コマンドを持つ節だけ**を1 stepにする。step の action は、その節で最後に現れる対応コマンドから決める。
- 出力は決定的である。同じ入力と同じフラグからは同じバイト列になる。
- 何も実行しない。入力の Markdown を読み、テキストを書くだけである。

## 手順書の identity を SHO の版と対応づける（`--receipt`）

`--receipt <path>` は、書き出した手順書の bytes と、読んだ runbook の bytes の対応を JSON で書く。

```json
{
  "schemaVersion": "sho.ops-manual.export-receipt/v0",
  "manual": "sho-authoring-walkthrough",
  "manualDigest": "sha256:...",
  "runbookDigest": "sha256:...",
  "verifiedBy": "sho-runbook-test",
  "verifiedAt": "<--verified-at の値（指定時のみ）>"
}
```

- `runbookDigest` は入力 runbook の bytes の SHA-256。SHO の保存 Source・固定版が同じ bytes に対して記録する revision digest と突き合わせるための値である。
- `runbookDigest` は SHO の document profile（`bin/sho-edit.cjs open` が返す `disk.sha256`）と同じ bytes の digest であることを試験（OMX09）で固定している。
- `manualDigest` は書き出した `*.ops.md` の bytes の SHA-256。TEI の `tei operations-manual` が `artifactDigest` として返す値と同じ綴り（`sha256:`）である。
- manual 自身の stdout は手順書の bytes のまま（receipt を書いた通知は stderr）。`--out` と併用でき、同じ入力・同じフラグからは同じ receipt になる。
- receipt は **identity の対応**だけを述べる。レビュー済み・現在・完全・意味受理を主張しない。

**対応の形（設計）**: SHO で文書を保存したときの Source revision digest = receipt の `runbookDigest`。SHO から export した manual を TEI が読んだときの `artifactDigest` = receipt の `manualDigest`。したがって「SHO のどの保存版から、どの manual が生まれたか」を、両製品の受理を混ぜずに突き合わせられる。実手順書が main に載った後の一巡（SHO Writer で保存→export→TEIで読む）は [sho-composer #61](https://github.com/hat47x/sho-composer/issues/61) で追跡する。
## コマンドと action の対応

| コマンド | action |
| --- | --- |
| `node bin/sho-doc.cjs open` | `manual:sho-doc-open` |
| `node bin/sho-doc.cjs resume` | `manual:sho-doc-resume` |
| `node bin/sho-edit.cjs regions` | `screen:sho-edit-regions` |
| `node bin/sho-edit.cjs locate`・`resolve` | `screen:sho-edit-locate`・`screen:sho-edit-resolve` |
| `node bin/sho-edit.cjs display` | `ui:sho-edit-display` |
| `node bin/sho-edit.cjs replace`・`apply-key` | `manual:sho-edit-replace`・`manual:sho-edit-apply-key` |
| `node bin/sho-edit.cjs recover` | `job:sho-edit-recover` |
| `tei.exe model <verb> ...` | `manual:tei-model-<verb>` |

`manual`・`screen`・`ui`・`job` は、TEI が「宣言済みの操作」ではなく**運用の事実**として扱う種類である。したがって TEI 側は SHO の操作を意味として取り込まず、仕様発掘の候補（`undesigned-action`）として報告する。`application` は書かない（SHO の CLI・画面は TEI の Application ではないため、TEI 側は `manual-without-application` として扱う）。

## 何を主張しないか

- 書き出した手順書がレビュー済み・現在・完全であることは主張しない。`verified-by` は元の手順書を実行する SHO の runbook 試験の名前であり、`verified-at` は呼び出し側が渡した日付である。
- 元の手順書の散文は写さない。step の note は `-` であり、条件や意図を推測しない。
- 実行・Effect・保存・受理を確かめない。エクスポートは読取りとテキスト出力だけである。

## 試験とCI

- `test/ops-manual-export.test.cjs` が、試験入力 `test/fixtures/sho-walkthrough-runbook.md` から書き出した結果を検証する（節数・action・4列・決定性・終了コード・`--out`・`--receipt` の digest 対応・SHOのdocument profileが報告する保存Sourceのsha256との一致）。
- `.github/workflows/sho-ops-manual-export.yml` がその試験を実行する。
- 試験入力は、実リポジトリの実行可能な手順書 `docs/sho-authoring-walkthrough-2026-12.md` の**コマンド行だけ**を写したものである。実手順書は `test/runbook.test.cjs` が実行して検証しており、写しは実行しない。

## 実測（2026-12-09）

- `node --test test/ops-manual-export.test.cjs` = 9件 pass（節数・action・4列・決定性・終了コード・`--out`・receipt の digest 対応・SHO document profile との digest 一致）。
- このリポジトリの試験入力を書き出した `sho.ops.md` を、TEIの `tei operations-manual -workspace reference/workspace` で読んだ結果: 手順書1冊・step 8、checks 1（`manual-without-application`）、`undesigned-action` 候補8件、生成シナリオ0件、`notGenerated` 8件（`manual-application-not-comparable`）。**TEIはSHOの操作を意味として取り込まず、運用の事実として発掘した。**
- 未確認: 実リポジトリの手順書 `docs/sho-authoring-walkthrough-2026-12.md` はこの書き出し時点で main に無いため、実手順書でのエクスポートは未実施（試験入力は同手順書のコマンド行の写し）。TEI側の双方向検査・生成試験・生成AIの根拠は、TEIリポジトリのPRで実測している。
## 次の段階

実手順書が main にある状態でエクスポートし、TEI の `tei operations-manual` に渡して、双方向検査・仕様発掘・生成試験・生成AIの根拠を読む。SHO Writer と保存・レビュー単位を対応づける作業は [sho-composer #61](https://github.com/hat47x/sho-composer/issues/61) で追跡する。

## クロス製品の一巡（synthetic runbook、CI）

専用workflow `SHO to TEI operation-manual round trip (synthetic runbook)` が、**実SHO exporter** と **実TEI CLI** を1回の実行で往復させる。

- `scripts/tei-sho-ops-manual-roundtrip-p0.cjs` が、fixture runbook を export（`--receipt`）し、TEI の pin 済み checkout で `tei operations-manual -root <exported> -workspace reference/workspace` を実行する。
- **`receipt.manualDigest` = TEI の `artifactDigest`** を比較し、TEI が step 数と `manual-without-application` を述べることを確認する。
- runner は **実手順書を自動で優先する**：`docs/sho-authoring-walkthrough-2026-12.md` が checkout に在ればそれを読み（receipt の `runbookKind: "real"`・`claims.realRunbookUsed: true`）、無ければ synthetic fixture を読む（`runbookKind: "fixture"`・`realRunbookUsed: false`・`notRun` に「実手順書は未統合」）。workflowはreceiptの `runbookKind` とclaimsの整合を検証する。
- したがって実手順書が SHO の origin/main に載れば、**同じworkflowが自動で実文書の一巡を実行する**。現時点では未統合のため fixture で一巡し、SHO Writer保存・実DB・意味受理は実行しない（claims はそれら false）。
- TEI の pin は、`tei operations-manual` を最初に含む main の merge commit（TEI PR #8147 = `6f26ff49c`）に固定する。