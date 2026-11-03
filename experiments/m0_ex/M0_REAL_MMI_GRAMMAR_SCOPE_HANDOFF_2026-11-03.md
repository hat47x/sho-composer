# M0-G1の分割：SHO Research LinkとMMIファイル参照は同じMarkdownでも別の構文Role

**2026-11-03／Draft検討。** 独立Node/Python Parser CI（SHO Draft #13、[Actions #41634061920](https://github.com/hat47x/sho-composer/actions/runs/41634061920)）の後続。SHO #7/ #3/ #4、MMI #658、TAI外部Harnessの既存責務を結ぶ。SHO/実Editor/連携製品の受入完了を宣言しない。

## 追加した実際のMMI入口の調査

MMI mainの `03_Implement/src/application/deliveryAudit.ts` では `auditDeliveryReferences` が**ファイルに保存されたMarkdown**を読取り、`observeDeliveryFiles` と `inventoryDesignSources` と `compareDeliveryFileInventory` を使って `file-only-excel-mmi-embeds` を観測する。参照抽出は `src/application/deliveryFileObservation.ts` の `extractEmbedQueries` を再利用する。明示されたScopeは、**Excelの全ファイル埋め込み**であってMarkdown一般Linkや研究論文・納品契約Requiredの完全列挙ではない。実際のMMIは `markdown-it 14.3.3` に依存するが、通常のLink抽出とこのMMI納品監査は**別の解釈入口**。

### 共通Markdownでの異なる3つの観測

```markdown
# 研究資料と納品候補
- [論文](https://example.org/paper) — 研究上の外部候補
- ![[../excel/a.xlsx]] — MMI納品監査対象のファイル埋込
```

| 読み手・機能 | 上の入力から抽出する対象 | 成功しても言えないこと |
| --- | --- | --- |
| SHO L0 Research Index候補（read-only markdown-it Link token） | 普通のMarkdown Link（論文URL） | MMIのExcelファイル埋め込みが0、原典を実取得した、学術引用と確認した、全Rendererリンクを網羅 |
| MMI実 `delivery-audit`（`observeDeliveryFiles`） | `![[../excel/a.xlsx]]` の全ファイルExcel embed | 普通の研究論文URLを読んだ、Requiredを満たした、OOXMLの意味が正しい、SHOの保存正本に適用可能 |
| Markdown HTML Renderer/VS Code Preview | Parser profile・生HTML許可・サニタイズ・表示条件に相対的なリンク、画像等 | 構文索引の完全性、ブラウザの通信0、実リンク到達、AIへSourceが渡った |

**反転例**：同じ入力行を `![[../excel/a.xlsx]]` から `[設計書](../excel/a.xlsx)` へ書き直すと、SHO候補のMarkdown Linkは増えるが、MMIの**全ファイルExcel embed**は減る。ファイルの存在や所在が同じでも構文Roleが異なるため、別のIndex/監査完了と見なしてはいけない。

## MMI実コードを使う限定実験

[MMI Draft PR #760](https://github.com/hat47x/markdown-matrix-injector/pull/760)の**新規T15**：`03_Implement/test/deliveryAuditResearchIndexGrammarBoundary.test.ts`。製品Application `auditDeliveryReferences` を上記の共通Markdown実ファイルに呼び、結果と独立 `MarkdownIt('commonmark')` Link tokenを同じSourceから取得する。合成XLSXは実バイトで作成し、raw Markdownと物理Sourceは変更せず、構文だけを書き換えた二段を観測する。

**2026-11-03実測で更新**：MMI PR #760のT15実コードはcommit `841d0b51d100fe3ed3443752d8f2cc0392408b91`。GitHub CI [#41641663685](https://github.com/hat47x/markdown-matrix-injector/actions/runs/41641663685)で **Ubuntu製品／Windows製品／researchすべてSUCCESS**。Ubuntu製品Jobの実ログには `ok 361 - T15: Markdown research links are not whole-file Excel MMI embeds` と明記。Ubuntu製品は **1343 tests / 1341 pass / 0 fail / 2 skip**、Windows製品は **1343 tests / 1339 pass / 0 fail / 4 skip**。これは上記合成1文書について**実MMI ApplicationのExcel Embed解釈**と**同一原文への独立markdown-it通常Link解釈**が想定通り別集合を返した限定証拠であり、実SHO Reader/Editor、SHO-MMI実結合、実Previewや原典取得は未実施。PRはDraft／未マージ。

## 製品G1を二つに分けて合格範囲を誤認しない

| ゲート | 何を実消費するか | 状態 |
| --- | --- | --- |
| **G0**：独立構文期待との一致 | 固定RI-L0-01/02を外部PythonとNode markdown-itで解析 | SHO GitHub CI 30 Python + 8 Node 全PASS |
| **G1-MMI**：既存MMI固有参照の実入口 | 実 `auditDeliveryReferences` がディスクMarkdownからExcel埋込のみを抽出し、通常Linkを混同しない | **MMI PR #760の実Application+CI T15に限定して確認済み**（Ubuntu/Windows製品Job SUCCESS、PR未merge） |
| **G1-SHO**：SHOの実Research Index Reader | 実際のSHO Editor/CLIが消費したbyteとParser+Plugin設定でResearch Linkを解析 | **未実装／NOT RUN** |
| **G2**：SHO Writer/保存再開 | 実SHOのno-op Save、局所byte-span Patch、未知syntax・改行/BOM保持、閉じる→開く | **NOT RUN** |
| **G3/G4**：Storage競合・Renderer/AI Consumer | 実Storage fence・ABA・部分effect、UI表示と外部送出の実Source | **NOT RUN** |

各Consumerが本当に読んだSource/Document revisionとraw byte digest、Grammar/Profile/Scope、実結果/未確認を**受入票上で別に束縛**する。現行MMI報告にはMarkdown原文のdigestが内包されないため、外側の受入記録と実消費版を突合できる範囲に限定する。取得先のURLを索引表示しただけでHTTP取得・論文理解・AI送信済みとはしない。

## 開発順序・影響するOwner

1. **MMI #658 / PR #760**：T15実CIの製品Job/実ログを確認済み。G1-MMIの**この限定的な実Application入出力のみ**「実観測済み」とする。T6のHTMLコメント/例示除外は別Draft #755、T13の未保存Buffer/旧Report資格は同#760既存テスト。PRを無断mergeしない。
2. **SHO #7/#3**：実SHO Parser/Reader/Editorの文法・Source/Linkを独立期待で検証し、通常LinkとMMI埋め込みを別Roleで扱う。MMI側のExcel-only監査を新しいSHO Research Link Parserとして使い回さない。
3. **SHO #4/#2**：元Markdown Sourceを正本として保持し、通常Save/Explicit Copy/Reviewが異なる状態であることを実保存時に確かめる。分析用ASTで元Sourceを再生成しない。
4. **SHO #8/#9/#10**：目的相対Slice、出典取得、異なるCoverage母集団、外部AI Tool呼出しの実効果、情報等価Plain対照を別評価。

新しい共通Grammar正本・中央Registry/Host・第二Document Ledger・同一URIからの意味自動受理は、この境界テストから導入しない。実製品の改修方針や跨プロジェクトの受理は各Owner判断。
