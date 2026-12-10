# 手順書を TEI の運用手順書形式へ書き出す（`bin/sho-ops-manual-export.cjs`）

SHO の手順書を、TEI の `tei operations-manual` が読む `*.ops.md` 形式へ書き出す。
TEI 側の設計は TEI リポジトリの `plan/design/OPERATION_MANUAL_AS_KNOWLEDGE_ASSET_2026-12.md`（[TEI #7965](https://github.com/hat47x/tei-platform/issues/7965)）。

## 何をするか

```bash
node bin/sho-ops-manual-export.cjs <runbook.md> [--verified-at <date>] [--out <path>] [--receipt <path>]
```

- 入力の Markdown を読み、frontmatter（`manual`・`title`・`status: exported`、指定時のみ `verified-at`）と、節ごとの `tei-ops-step` 表を書く。`verified-by` は**書かない**（この書き出しが検証・受理の証跡を持たないため）。
- 節（`## `）ごとに**コマンドを持つ節だけ**を1 stepにする。step の action は、その節で最後に現れる対応コマンドから決める。**出力は投影である**：節の散文・条件・副作用は写さず、コマンドを持たない節は書き出さない。落ちた節は stderr に件数付きで列挙する（`note: N of M sections ...`）。
- 出力は決定的である。同じ入力と同じフラグからは同じバイト列になる。
- 何も実行しない。入力の Markdown を読み、テキストを書くだけである。

## 手順書の identity を SHO の版と対応づける（`--receipt`）

`--receipt <path>` は、書き出した手順書の bytes と、読んだ runbook の bytes の対応を JSON で書く。

```json
{
  "schemaVersion": "sho.ops-manual.export-receipt/v1",
  "manual": "sho-authoring-walkthrough",
  "manualDigest": "sha256:...",
  "runbookDigest": "sha256:...",
  "producedBy": "sho-ops-manual-exporter",
  "verifiedAt": "<--verified-at の値（指定時のみ）>"
}
```

- `runbookDigest` は入力 runbook の**生の bytes**（ディスク上のそのまま。UTF-8 でなくても digest はファイル自身の内容）の SHA-256。SHO の保存 Source・固定版が同じ bytes に対して記録する revision digest と突き合わせるための値である。
- `runbookDigest` は SHO の document profile（`bin/sho-edit.cjs open` が返す `disk.sha256`）と同じ bytes の digest であることを試験（OMX09）で固定している。
- `manualDigest` は書き出した `*.ops.md` の bytes の SHA-256。TEI の `tei operations-manual` が `artifactDigest` として返す値と同じ綴り（`sha256:`）である。
- manual 自身の stdout は手順書の bytes のまま（receipt を書いた通知は stderr）。`--out` と併用でき、同じ入力・同じフラグからは同じ receipt になる。
- `producedBy` は receipt を書いた**道具**の名前であり、レビュアーではない。receipt は **identity の対応**だけを述べる。レビュー済み・現在・完全・意味受理を主張しない。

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

- 書き出した手順書がレビュー済み・現在・完全・意味受理されたことは主張しない。`status: exported` は出所（書き出し物であること）を示すメタデータであり、TEI の受理状態ではない。`verified-by` は書かない。`verified-at` は、呼び出し側が**実検証の証跡のある**日付を渡したときだけ載る（roundtrip のCIは渡さない）。
- 元の手順書の散文は写さない。step の note は `-` であり、条件や意図を推測しない。
- 実行・Effect・保存・受理を確かめない。エクスポートは読取りとテキスト出力だけである。

## 試験とCI

- `test/ops-manual-export.test.cjs` が、試験入力 `test/fixtures/sho-walkthrough-runbook.md` から書き出した結果を検証する（節数・action・4列・決定性・終了コード・`--out`・`--receipt` の digest 対応・SHOのdocument profileが報告する保存Sourceのsha256との一致）。
- `.github/workflows/sho-ops-manual-export.yml` がその試験を実行する。
- 試験入力は、実リポジトリの実行可能な手順書 `docs/sho-authoring-walkthrough-2026-12.md` の**コマンド行だけ**を写したものである。実手順書は `test/runbook.test.cjs` が実行して検証しており、写しは実行しない。

## 実測（2026-12-09）

- `node --test test/ops-manual-export.test.cjs` = 10件 pass（節数・action・4列・決定性・終了コード・`--out`・receipt の digest 対応・SHO document profile との digest 一致・**投影損失の明示**）。
- このリポジトリの試験入力を書き出した `sho.ops.md` を、TEIの `tei operations-manual -workspace reference/workspace` で読んだ結果: 手順書1冊・step 8、checks 1（`manual-without-application`）、`undesigned-action` 候補8件、生成シナリオ0件、`notGenerated` 8件（`manual-application-not-comparable`）。**TEIはSHOの操作を意味として取り込まず、運用の事実として発掘した。**
- 実手順書 `docs/sho-authoring-walkthrough-2026-12.md` は SHO #68 で origin/main に統合済み。roundtrip workflow（下節）が**実文書を必須**として一巡をCI実行する（fixture への切替は失敗扱い）。
## 次の段階

## Writer保存→review record の一巡（D9実証、CI）

roundtrip workflow が **Writer保存の経路**も実証する（`scripts/sho-ops-manual-review-p1.cjs`）。実手順書の**写し**に対して `sho-edit open`（保存前profile）→ `sho-doc save --note`（保存receipt）→ `sho-edit open`（保存後profile、digest変化を断言）→ export（保存後bytesのdigestをreceiptが持つ）→ TEI読取り（artifactDigest一致）→ **review record**（`src/ops-manual-review-record.cjs`）。

- review record（`sho.ops-manual.review-record/v0`）は revision・reviewScope・SHO/TEI のSHA・両digest・artifactDigest・runId を束ねる。**保存のたびに revision が上がり、旧recordは上書きされず保持される**（上書きは拒否される）。
- claims: `writerSaved`/`reviewRecordKept` はこの経路が確立する事実、`meaningAcceptedByOwner` は false のまま（Owner受理は別）。ceiling を超える値は module が拒否する。
- workflow は 2 revision（保存2回・digestが異なる）の生成・旧record保持・digest束縛・SHO/TEI SHA一致を検証し、record を90日artifactに保持する。
- 意味受理・複数レビュアーの運用・実DB・実組込みは未実行（notRun に明示）。

## 次の段階

保存→export→TEI→review record の一巡は実証済み（上節）。残るは review record を運用のレビュー単位（複数レビュアー・受理状態）へ広げる設計で、[sho-composer #61](https://github.com/hat47x/sho-composer/issues/61) で追跡する。

## クロス製品の一巡（実文書、CI）

専用workflow `SHO to TEI operation-manual round trip` が、**実SHO exporter** と **実TEI CLI** を1回の実行で往復させる。

- `scripts/tei-sho-ops-manual-roundtrip-p0.cjs` が、**実手順書**（`docs/sho-authoring-walkthrough-2026-12.md`）を export（`--receipt`）し、TEI の pin 済み checkout で `tei operations-manual -root <exported> -workspace reference/workspace` を実行する。
- **`receipt.manualDigest` = TEI の `artifactDigest`** を比較し、TEI が step 数と `manual-without-application` を述べることを確認する。
- runner は実手順書を優先し（fixture は実文書が無い checkout のための後退），receipt の `runbookKind` に記録する。workflow は **`runbookKind: "real"` を必須**とし、fixture への切替を成功扱いしない。receipt は `shoHead`（この checkout の実SHA）を持ち、workflow が checkout の実SHA と突き合わせる。step 数（8）はこの文書版の独立期待として workflow が固定し、後継版は明示的に更新する。
- 実手順書は SHO #68 で origin/main に載っている。SHO Writer保存・実DB・意味受理は実行しない（claims はそれら false、workflow が notRun の明示まで検証する）。receipt の artifact は 90 日保持する。
- TEI の pin は、`tei operations-manual` を最初に含む main の merge commit（TEI PR #8147 = `6f26ff49c`）に固定する。