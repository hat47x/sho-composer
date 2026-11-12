# SUI → SHO：製品横断Handoff票による二製品実受領の限定試験

> **候補・明示的なローカル試験（2026-11-11）**。二つのリポジトリを同一端末に checkout し、**合成データだけ**を一つの Handoff 操作で渡す。外部公開、Host Grant、SHO Writer、元資料 Reader、OKF Concept/SEI 意味受理、TEI 受領は一切行わない。

## 目的と既存の証拠

- **Producer（SUI）**：`buildContextProjection` → `renderReadOnlyMarkdownDraft` が作る 354 bytes の read-only Markdown。独立期待 SHA-256 `7fd6fde2…71cd` は [既存P0契約](../../../sui-sensemaking/03_Implement/frontend/src/export/context_projection_markdown_handoff.test.ts) から変更しない。
- **Consumer（SHO）**：`bin/sho-inspect.cjs` の実 CLI。markdown-it 14.3.3、`source.sha256`・`byteLength`・`revision=unknown`・`coverage` を実読取で返す。
- **従前のP0試験**（`scripts/sui-sho-onefile-p0.cjs`）は **byte の一致だけ**を確認した。元製品・対象ID・Revision・開示Scope・参照先・未解決情報・用途上の制限が運ばれず、Source 更新・別Session・Harness 切替・部分受領の別判定もできなかった。
- **今回増やす証拠**：票 `yi.handoff.context/v1` を同梱し、Consumer が**票を信じずに payload を独立再読取**して受領Receiptを返す。そして必須の負例を一項目ずつ実注入する。

## 経路

```
SUI 実Producer (vitest, handoff_context_emit.test.ts)
   → 一時ディレクトリへ payload 1ファイル + 票 1ファイル（単一のHandoff操作）
SHO 実Consumer (bin/sho-inspect.cjs handoff <票>)
   → 票の厳格検証 → payload の独立再読取 → byte/digest 照合 → 受領Receipt
```

Runner は **両製品の実入口**を呼ぶ。製品契約の再実装はしない。

## 実行

```sh
node scripts/handoff-cross-product.cjs --sui-frontend '<ABSOLUTE_SUI_CHECKOUT>/03_Implement/frontend'
```

- 引数省略・相対Pathでは実行しない（exit 2）。
- Producer 起動**前に**、SUI の Git root・期待レイアウト・**Producer入力3ファイルのgit blob SHA**・それらのpathに未コミット変更がないことを確認する。不一致なら Producer を実行せず失敗する。
- repo全体のHEAD一致は要求しない。無関係な開発中のcommitで試験が不成立にならない一方、Producerコードが変わると崩れる。ピンは独立にProducer差分を確認したときだけ更新する。
- 成功時のみ JSON の限定Receiptを標準出力する。一時ディレクトリは成功・失敗とも消去する。
- Receipt は実checkoutパスとピン留めblobを記録する。第三者が同じ条件を再現できる。

## 検証項目と失敗の意味

| 段階 | 実際に確かめること | 不足・拒否 |
| --- | --- | --- |
| SUI Producer | 354 bytes／独立期待SHA、payload・票の2ファイル、原本（Card生データ・Island題名・Document題名）が書出に含まれない | 相対Path・既存ファイル・HEAD不一致・tracked dirty はエラー |
| SHO Consumer | 実CLI exit 0、`status=received`、parser 14.3.3、実bytesのSHA/byte数、`revision=unknown`、coverage 全false、未解決3件・義務2件・依存2件が運ばれる | payload 不一致は解釈より先に fail-closed |
| Source 更新（受領後） | payload を書き換えると次の受領は `handoff-payload-size-mismatch` | 更新を「同じ内容」として受けない |
| 第二Session | 別 `--session` で再受領。payload・claims は同一、`sessionInheritedAuthority=false` | 前Sessionの資格を継承しない |
| Harness 切替 | 別 `--harness` で再受領。claims は完全一致、`authorityCarried=false`・`externalDisclosure=false` | 権限増幅・未承認Sourceの自動送出をしない |
| 部分受領 | payload を 100 bytes に切り詰めると `handoff-payload-size-mismatch`、stdout にReceiptなし | 部分を部分成功にしない |
| 票の改変 | `producer.grant` を足すと `handoff-authority-field` | 権限の密輸を拒否 |
| 会話履歴の主張 | `conversationHistory.included=true` は `handoff-conversation-history` | 履歴移行をHandoffと認めない |
| 開示Scopeの拡大 | `disclosure.scope=public` は `handoff-disclosure-scope-unknown` | 未知のScopeを安全側へ読み替えない |
| **受領Receiptの返送（G2）** | `--receipt-out` で書出したReceiptを、実SUIモジュールが票digestで独立に照合する。二度目は `handoff-receipt-exists` で拒否 | 上書きしない。Receiptの自己申告を信用しない |

### G2：Receiptの返送とProducer側の独立照合

`--receipt-out <absolute-dir>` を明示したときだけ、受領Receiptを1ファイル書出す。

- 未指定なら**1ファイルも作らない**（stdoutのみ）。
- 書出しは `wx`（新規作成のみ）。同名があれば既存を上書きせず `handoff-receipt-exists`。
- 受領が失敗した場合（payload不一致など）はReceiptを作らない。失敗にReceiptを付けない。
- 出力先は**絶対パスの実ディレクトリ**のみ。相対Path・不存在・symlink・通常ファイルを拒否する。
- `handoffId` はbare filenameのみ。`../` 等でpathを組み立てない。
- 書出したbytesを独立に再読取し、同一であることを確認する（`readBackVerified=true`）。

Producer（SUI）側は `handoff_receipt_review.ts` で独立に照合する。票digestは**呼び出し側が自分の票から計算**して渡し、Receiptの自己申告を使わない。

| Receiptの状態 | Producer側の判定 |
| --- | --- |
| 票digestが一致 | `matched` |
| 別の票を指す | `mismatch` |
| `claims.meaningAccepted` / `sourceRevisionCurrent` が true | `claim-not-accepted` |
| `authorityCarried`・`writerInvoked`・`externalDisclosure`・`sessionInheritedAuthority`・`conversationHistoryIncluded`・`originalSourcesRead`・`externalSourcesAcquired` が true | `receipt-authority` |
| 権限系keyがどこかに出現 | `receipt-authority` |
| 未知のclaim | `matched` のまま `unknownClaims` に載せる（拒否しない） |
| 必須claimの欠落・schema/status不正 | `receipt-invalid` |

Runnerの観測 `receipt-returned-and-reviewed` がこの往復を実測する。

## 試験記録（2026-11-11 実実行）

実行結果のJSONは [handoff-cross-product-trial-receipt-2026-11-11.json](handoff-cross-product-trial-receipt-2026-11-11.json)。

- SUI HEAD `55f1c9f9776147ef820d05e5dd209178716cae7d`（Producer入力3ファイルはピン留めblobと一致・未変更）、SHO HEAD `f37f382`（tracked clean）、TEI は `origin/main`（`113f61aa85`）
  - Receipt の `shoHead` は**実行時点**のHEAD。Receiptファイル自身は同一commitで追加されるため、commit後のHEADはReceiptの値と一致しない。一致を要求する場合は Runner を再実行して齟齬を記録する。
  - 来歴ゲートは**repo全体のHEAD一致ではなくProducer入力のblobピン**。無関係な開発中commitで試験が不成立にならない一方、Producerコードが変わると崩れる。
- Node v24.19.0／Windows／markdown-it 14.3.3／Go 1.27.0（TEI CLI）
- 14件の観測すべて ok。Receipt の `claims` は `realProductProducer/Consumer=true`、`independentReread=true`、`harnessSwitchDoesNotAmplify=true`、`partialReceiptFailsClosed=true`、`conversationHistoryNotTransferred=true`、`authorityNotSmuggleable=true`、`receiptReturnedAndIndependentlyReviewed=true`、`teiReadonlyObservationCited=true`（三製品モード）
- 同時に `originalSourcesRead=false`・`sourceRevisionCurrent=false`・`meaningAccepted=false`・`seiDecisionAccepted=false`・`currentHostGrantVerified=false`・`timeOfCheckToUseLockVerified=false`・`writerInvoked=false`・`externalDisclosure=false`
- **Session再開について**：観測 `new-process-rereceive` は「別プロセス・別Sessionラベルで再受領し、payload・checks・carriedForward が完全一致」ことを示す。Receipt の `claims.newProcessRereceive=true`・`claims.harnessSessionResume="not-run"`。**実 Harness の Session 再開（Goal Round跨ぎ・Host再起動）は未実行**であり、これを合格として記録しない。

## 資格の上限

- これは**合成データ・ローカル一時ファイル・実製品の入口**による限定試験である。実 SUI ランタイム UI、実ネットワーク、実 SHO Writer、原本 Source、OKF/SEI 意味受理は含まない。
- **G3（三製品）** は `--tei-root` を明示したときだけ走る。TEIのread-only CLI（`tei.cli.model/v0`）を実実行し、その観測をSUIが票へ引用し、SHOが実CLIで受領するまでを確認する。TEI側の変更は無い。`--tei-root` 未指定なら `tei-readonly-observation-cited` は `not-run` のまま。
- **G5（ローカルAと外部CLI Bの受領一致）** は別Runner（`scripts/handoff-harness-switch.cjs`）。AはRunnerから実SHO CLIの直接起動（`deepseek-harness`はラベル）、Bは外部ARGV指定のClaude Code経由。**双方が実Agent経由だったことと、Bでも不正拡大Scopeを実拒否したことはこのRunnerの証拠ではない**。詳細：[G5実コード／Receipt資格の追補](handoff-harness-switch-trial-2026-11-11.md)。
- Runner の CI（`--sui-frontend` を与えない）では Producer を実行しない。通常CIのPASSを live handoff のPASSに数えない。
- G6（SEI Exact Bindingとの照合）は TAI の `evaluations/tools/check-handoff-sei-binding.cjs`。**照合であり意味受理ではない**。成功しても `reference-linked-unverified` に留める。
- 三製品以上の協調は **observed-pass**（`--tei-root` 明示時）。**Session 再開の実製品確認**（Goal Round跨ぎ・Host再起動）と**別 Harness への移行実試験**は **NOT RUN**。次の段階として [TAI の設計文書](../../../tai-pleroma/docs/yi-constellation/cross-product-handoff-context-v1-2026-11-11.md) に段階を分けて記す。
- 共通実行基盤の新設・権限境界の変更は行わない。Owner判断が必要な項目はそこへ残す。
