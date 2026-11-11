# SHO↔SUI 最小往復（G3）の限定試験

> **候補・明示的なローカル試験**。二つのリポジトリを同一端末に checkout し、合成データだけを一つの一時ディレクトリで往復させる。外部公開、Host Grant、意味受理、TEI接続は行わない。

## 対象

- SHO #31（選択Handoff）、#32（候補の差分確認と明示採用）、#33（結合試験）
- SUI #3430（構造Draft）、#3431（Markdownアウトライン候補）

## 一度の操作で実行する

両リポジトリで `npm ci` を済ませ、SUI Frontend の**絶対Path**を明示する（SHO RootはRunner自身の親ディレクトリ）。

```sh
cd '<SHO_CHECKOUT>'
node scripts/sui-sho-roundtrip-p0.cjs --sui-frontend '<ABSOLUTE_SUI_CHECKOUT>/03_Implement/frontend'
```

成功時はJSON Receiptを標準出力し、一時ディレクトリを消す。失敗時は調査用に残す。`--keep` で成功時も残す。通常CIでは `SHO_SUI_ROUNDTRIP_SUI_FRONTEND` が無いため、`test/sui-roundtrip.test.cjs` は**skip**する。

## 実行される段階

| 段階 | 実際に確かめること |
| --- | --- |
| SHO 選択 | 合成Markdownの段落を選択し、`sho.sui.selection/v1` に byte範囲・sha256・Document Revision（raw sha256, storageRevision unknown）・開示Scopeを固定する |
| SUI Producer | 実 `g3_roundtrip_producer.test.ts` が選択Envelopeを読み、構造Draftと `sui.sho.outline-candidate/v1` を `wx` で排他的に書く。Vitestの1/1 PASSと非skipを確認する |
| SHO 受領 | payloadのsha256/byteLengthを実bytesから再計算する。structureRevision・sourceRevision・selectionがSHO側と一致することを確認する |
| 別Draft採用 | 候補Markdownを新規Draftへ書き、元文書のbyte不変を確認する |
| 明示Patch | 複製文書の選択範囲だけを置換し、bufferのみ変更・選択外本文の保持・明示保存後の再Openを確認する |
| 旧Revision | 選択後に外部変更した文書へ旧候補を適用し、`stale-revision`・write 0を確認する |
| 損失隠蔽 | 空loss・`tree-candidate` 欠落lossを拒否することを確認する |
| 改ざん | payloadの同一長改ざんをdigest不一致で拒否することを確認する |

## 受領のClaim上限

- これは**合成データのローカル1往復**であり、製品UI E2E、外部公開、二次配布、SUIの公開範囲変更、文書の意味的受理ではない。
- 未公開情報の漏洩検査は、候補Markdown・封筒に現れないことに限る。SUIの全Card・原資料の非存在を証明しない。
- A→B→A は同一inode書換のため検出できない。Receiptは `abaRewriteDetectable: false` を保持し、成功しても「未変更」と主張しない。
- SHOの `revision` は `unknown` のまま（Storage version fenceは無い）。SUI構造Revisionは構造Draftのcanonical sha256で、意味の版ではない。
- Owner判断に残す: 文書の意味的受理、SUIの公開範囲、TEIモデル候補への接続。

## 試験記録（受入時に必ず埋める）

`SHO HEAD` / `SUI HEAD` / Node版 / OS / 実行コマンド / 初回失敗と修正差分 / Receiptの `sourceSha256`・`selectionSha256`・`structureRevision`・`candidateSha256`・`lossKinds`・`disclosureScope` / 残したAttemptディレクトリ（あれば） / 未実行項目 / 最終Owner判断（未受理）。
