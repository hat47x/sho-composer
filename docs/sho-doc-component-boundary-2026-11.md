# SHO Draft Document CLI — 部品境界（起動契約）

**Draft・未検証。** この文書は `bin/sho-doc.cjs` が外部Consumer（TEI Studioを含む）から見てどう振る舞うかを、**現在の実装の説明**として固定する。契約の正本はTEI repositoryの[TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md)であり、ここには複製しない。組込み形態（子プロセス／Wails資産）は未測定で、この文書は**子プロセス起動を前提にした現在の挙動**を書く。

## 副命令

| 副命令 | 引数 | 成功時の標準出力 | 終了コード |
| --- | --- | --- | --- |
| `open` | `<draft.json> <document.md>` | 1つのJSONオブジェクト（`sho-draft-open`） | 0=作成 / 1=拒否・不確実 / 2=引数・読込失敗 |
| `save` | `<document.md> [--note "著者文"] [--reason explicit-save]` | 1つのJSONオブジェクト（`sho-draft-save`） | 0=保存 / 1=競合・失敗 / 2=引数失敗 |
| `resume` | `<document.md>` | 1つのJSONオブジェクト（`sho-draft-resume`） | 0=読取 / 1=読取失敗 / 2=引数失敗 |

- 位置引数の数が違う・未知の`--flag`・`--flag`に値が無い → 終了コード2、標準エラーにJSON诊断。
- 標準出力は**常に1つのJSONオブジェクト**。標準エラーは引数・読込の失敗時のみ。
- ドメイン失敗（文書が無い・上書き拒否）は標準出力のJSONで `status`/`reason`/`effect` を返し、標準エラーは空。

## Receiptの必須キー

| 副命令 | キー |
| --- | --- |
| `open` | `kind`・`status`・`effect`・`path`・`draftId`・`documentKind`・`occurrenceCount`・`sha256`・`byteLength`・`claims` |
| `save` | `kind`・`status`・`effect`・`path`・`base`・`candidate`・`writeCount`・`createdFiles`・`revision`・`coverage`・`document`・`claims` |
| `resume` | `kind`・`status`・`effect`・`path`・`sha256`・`byteLength`・`header`・`expectedOccurrences`・`occurrences`・`missingOccurrences`・`unexpectedOccurrences`・`authorEditedGeneratedBlocks`・`authorByteLength`・`lineCount`・`claims` |

## Occurrence status（閉集合）

`resume` と `save.document` が返す `occurrences[].status` は次の5値のみ。自由文を増やさない。

| 値 | 意味 |
| --- | --- |
| `intact` | 生成ブロックが存在し、SHOが書いたbyteと一致 |
| `authorEditedGeneratedBlock` | 生成ブロックが存在するがbyteが違う（著者が内部を編集）。**修復しない** |
| `unterminated-occurrence` | beginマーカーに対応するendマーカーが無い |
| `unterminated-end-without-begin` | 開いていないblockのendマーカーが現れた |
| `mismatched-end-marker` | 開いているblockと異なるidのendマーカーが現れた |

TEI repositoryの相互CI（U-02）はこの文字集合とReceiptのキーに依存する。破壊的変更は `test/sho-doc-cli-contract.test.cjs` で落ちる。

## 常にfalseのclaims

`open`・`save`・`resume` のReceiptは次を**常にfalse**で持つ。ここがtrueになる経路は存在しない。

- `teiModelIngested` — 保存はTEIモデルへの取込みではない
- `acceptedMeaningUpdated` — 保存はAccepted Meaningの更新ではない
- `referencesResolved` — 引用は記録するだけで解決しない
- `modelReferenceVerified` — モデル参照は記録として報告し、検証したとは言わない

## 未解決

- **組込み形態**（子プロセス／Wails資材への静的組込み／外部プロセス）は未測定。TEI Studio側のC-2でA/B測定してから決める。
- **起動時間・失敗分類・Port認可**の実測値は無い。数値目標を先に決めない。
- SHO不在・版不一致・起動失敗をConsumerが判別できるcodeの实装はConsumer側（TEI Studio）の着手待ち。
- `revision` はStorage版/fence/CASが無いため常に `'unknown'`。
