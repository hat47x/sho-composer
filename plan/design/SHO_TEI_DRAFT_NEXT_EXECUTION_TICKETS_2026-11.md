# SHO：TEI文書Draft消費側の後続実行チケット（2026-11-11）

**Draft・Owner未受理。** 本文書は [PR #36](https://github.com/hat47x/sho-composer/pull/36)（`src/document-draft.cjs`・`bin/sho-doc.cjs`：TEI受理済みモデルのDraftを開き・編集し・保存・再開する）の**次の作業を、後続の実装者が順番に消化できる形**にした実行チケットである。契約の正本はTEI repositoryの[TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md)と[TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md)に置き、このrepositoryには複製しない。新しいGate名・第二正本・共通Host/Registryは作らない。

## 0. 現在地（このチケット群の前提）

| 既に実装済み（PR #36） | まだ無いもの |
| --- | --- |
| Draft受領・検証（schema/effect/id/occurrenceの必須項目） | Draftの**再投影マージ**（著者編集と新Draftの突合せ） |
| 生成Occurrenceのマーカー囲みと著者領域の分離 | 永続Occurrence ID（現在はsnapshot-local） |
| 著者が生成領域を編集した場合の報告（修復しない） | 引用の**解決・検証**（現在は`recorded-not-resolved`） |
| Occerrence全体の削除検出（文書冒頭のマーカー一覧） | `diagram`種別の構造保存（現在はJSONをそのまま保存） |
| `save`（競合時は書かない）・no-op zero write・`resume` | `crud-table`・`specification`・`frozen-delivery` のDraft受領 |
| TEI実CLIとの相互実証（合成Workspace・ローカル） | **CI上の相互実証**（同一Attempt） |
| `src/g2-document.cjs`（PR #30）の再利用 | TEI Studioからの実組込み |

**証跡の型**：各チケットの「完了」は、**exact HEAD の GitHub Actions（Ubuntu/Windows）が success で、実Job logの `# tests/# pass/# fail/# skipped` を読めること**をもって主張する。ローカルPASS・1OS成功・過去のCI成功は現在の資格にしない。

## 1. 利用できる既存ツール（次実装者はこれを使う）

| ツール | 用途 | 使い方 |
| --- | --- | --- |
| `src/document-draft.cjs` | Draft受領・渲染・occurrence分離・保存・再開 | `parseDraft`／`renderDocument`／`openDraft`／`saveDocument`／`resumeDocument` |
| `src/g2-document.cjs` | 文書Session（raw bytes正本・競合検出・readback） | `openDocument({ path, io })` → `session.save()` |
| `src/g2-references.cjs` | 引用Register（意図／名目解決先／取得byte／Fingerprint／Review） | `createReferenceRegister({ root, fetcher })` |
| `bin/sho-doc.cjs` | Draft文書CLI | `node bin/sho-doc.cjs open\|save\|resume` |
| `bin/sho-edit.cjs` | 通常文書CLI（Draft無し） | `node bin/sho-edit.cjs replace doc --old X --new Y` |
| `test/helpers/cli-io-hook.cjs` | CLI経由の競合・部分書込注入 | `node --require test/helpers/cli-io-hook.cjs bin/sho-doc.cjs ...` |
| `scripts/sui-sho-roundtrip-p0.cjs` | 二checkout間の実round trip（パターンの見本） | 相互CI（T-05）の雛形に使う |

---

## 2. Track T：Draft消費側の完成（Owner：[SHO #19](https://github.com/hat47x/sho-composer/issues/19)／[#4](https://github.com/hat47x/sho-composer/issues/4)）

### T-01 `diagram` Occurrenceの構造保存（描画はしない）

- **目的**：TEI側の段階3（`three-element-diagram`）が来たとき、SHOが**構造記述をそのまま保存**し、描画・編集は別資格であることを明示する。
- **依存**：TEI側の段階3（未実装）。**先にSHO側の受入用意だけをする**（TEIが来るまで`diagram`はJSONをそのまま保存する現状挙動で足りることを試験で固定）。
- **触るファイル**：`src/document-draft.cjs`（`occurrenceBody`の`diagram`分岐）、`test/document-draft.test.cjs`。
- **最小実装**：`diagram` Occurrenceは `nodes`/`edges` の identity・出典を**文字列として保存**する。SHOは並べ替え・省略・正規化をしない（raw byte忠実）。`resume`は`diagram`のdigest不一致を`authorEditedGeneratedBlock`として報告する（他種別と同一）。
- **独立Expected**：
  - T-01a `diagram` Occurrenceを含むDraftをopen→resumeで`intact`。
  - T-01b 著者がdiagramブロック内を1文字変えると`authorEditedGeneratedBlock`（自動修復しない）。
  - T-01c SHOはdiagramを**描画しない**（画像生成・SVG・Canvas出力がないことを静的検査とテストで担保）。
- **Done means**：T-01a〜cがPASS。TEI側の段階3到着後はそのDraftで同じ3試験を回す。
- **非目標**：図面Editor・レイアウト・Renderer・逆編集。

### T-02 引用Occurrenceと引用Registerの関係（Owner判断ゲート）

- **目的**：Draft引用（`recorded-not-resolved`＝記録のみ）と `src/g2-references.cjs` のRegister（意図／名目解決先／取得byte／宣言/観測Fingerprint／Review現在性）が**別モード**である現状を、実装としても検討としても確定させる。
- **選択肢**：(a) 現状維持（別モード併存）、(b) Draft引用をRegisterの**未取得エントリ**として登録する（取得は明示acquireのみ）、(c) Registerへ統合しDraft引用を廃止。
- **触るファイル**：設計（`plan/design/`）＋採用後に `src/document-draft.cjs`。
- **独立Expected（採用後）**：T-02a 採用案(a)なら「Draft引用は解決しない」がテストで固定される（現状もこれ）。T-02b (b)ならopen時に未取得エントリができ、`acquire`までbyteは入らない。T-02c (c)なら既存Register試験が退行しない。
- **Done means**：Ownerが1案を選び文書化される。**採用前に統合実装しない**（現状は(a)で十分動く）。
- **非目標**：TEI/MMI/OKF Resolver本体（[#4](https://github.com/hat47x/sho-composer/issues/4)のD-01/D-02がOwner）。

### T-03 `resume` の所見の機械可読化

- **目的**：`resume` が返す`occurrences[].status`・`missingOccurrences`・`authorEditedGeneratedBlocks`を、**CIとTEI側reconcileが読める安定した形**にする（文字列の説明ではなくenum）。
- **触るファイル**：`src/document-draft.cjs`（status集合をexported constに）、`test/document-draft.test.cjs`。
- **最小実装**：`OCC_STATUS = { INTACT, AUTHOR_EDITED, UNTERMINATED, END_WITHOUT_BEGIN }` をexportする。`resume`はこれだけを返す（自由文を増やさない）。
- **独立Expected**：T-03a 全statusが閉集合であることをテストで固定。T-03b 未知statusを返す実装は失敗する。T-03c TEI側のreconcile（別repo）が同じ文字列を期待できることを、相互試験の期待値として文書化。
- **Done means**：T-03a〜cがPASSし、TEI側のC-1相互CIがこのenumを参照できる。
- **非目標**：診断文の自然生成・UI表示。

---

## 3. Track U：相互実証とCI（Owner：[SHO #19](https://github.com/hat47x/sho-composer/issues/19)）

### U-01 ローカル相互ランナーの常設化

- **目的**：`scripts/sui-sho-roundtrip-p0.cjs` のパターンを真似て、**TEI CLI（pinしたSHAでbuild）→ 本repoの`bin/sho-doc.cjs` → TEI CLI reconcile** を一括実行するローカルRunnerを置く。ローカル実証を再現可能にする。
- **触るファイル**：`scripts/tei-sho-draft-roundtrip-p0.cjs`（新規）、`test/tei-sho-roundtrip.test.cjs`（opt-in・**通常CIはskip**）。
- **最小実装**：TEI checkoutの絶対Pathを**必須引数**で受け取り、`go build ./cmd/tei`→合成Workspace生成→`sho-doc open/save/resume`→`tei model document-reconcile`を順に実行。成功時のみJSON receiptを出し、一時ファイルは消去する。TEIのGit root・tracked clean・HEAD一致を**Producer起動前に**確認する（`scripts/sui-sho-roundtrip-p0.cjs` の恒等ゲートを踏襲）。
- **独立Expected**：U-01a 引数省略・相対Pathでは実行しない。U-01b 偽TEI checkout（HEAD不一致・dirty）を起動前に拒否。U-01c receiptは`teiModelIngested=false`・`acceptedMeaningUpdated=false`を保持する。U-01d 通常CIではskip（非SkipPASSをローカルの合否と別に数えない）。
- **Done means**：U-01a〜dがPASS。**このRunnerのPASSを製品受入にしない**。
- **非目標**：ネットワーク越しの連携・外部配布・Owner受理。

### U-02 CI上の相互実証（TEI側ジョブと対）

- **目的**：TEI側のC-1（相互CI）がSHOをpin SHAでcheckoutしてround tripを回る。**このrepo側でやることは、pinされたSHAで動くことを確認するテストと、破壊的変更を検出する契約試験**。
- **触るファイル**：`.github/workflows/`（契約試験のみ。相互ジョブはTEI側が持つ）、`test/document-draft.test.cjs`。
- **最小実装**：`bin/sho-doc.cjs` の**入出力契約**（サブコマンド名・flag名・receiptの必須キー・status enum）を固定する試験をCIに含める。TEI側がこの契約に依存するので、破壊的変更はこの試験で落ちる。
- **独立Expected**：U-02a flag名変更・receiptキー削除でFAIL。U-02b 通常の内部変更ではPASS。U-02c Windows/Ubuntuの両方。
- **Done means**：U-02a〜cが両OSCIでsuccess。
- **非目標**：このrepo側でTEIをbuildする（二重にしない。TEI側のジョブが真実）。

---

## 4. Track V：TEI Studio組込みの準備（Owner：[SHO #19](https://github.com/hat47x/sho-composer/issues/19)／TEI [#1824](https://github.com/hat47x/tei-platform/issues/1824)）

### V-01 部品境界の明確化（子プロセス決着までの暫定）

- **目的**：TEI Studioが`bin/sho-doc.cjs`を子プロセスとして起動できるよう、**起動契約**（stdin/stdoutのJSON・exit code・失敗分類）を文書化する。Wails資産への静的組込みは測定後に決める（TEI側C-2）。
- **触るファイル**：`docs/`（部品境界の説明）、`bin/sho-doc.cjs`（必要ならヘルプの明確化）。
- **最小実装**：`open`/`save`/`resume` の**標準出力は1つのJSONオブジェクト**、標準エラーは失敗時のみ、exit codeは 0=成功／1=ドメイン失敗／2=引数・読込失敗、を文書化する（現状の挙動をそのまま記載する）。
- **独立Expected**：V-01a 3サブコマンドすべてが上記を満たす（テストで固定）。V-01b 失敗時に標準出力にJSON・標準エラーに診断の二者を混在させない。V-01c SHO不在・版不一致は呼出し元（Studio）が判別できるcodeを返す。
- **Done means**：V-01a〜cがPASSし、TEI側C-2がこの文書を参照できる。
- **非目標**：Studio実装・共通Host・SHO全Pluginの自動ロード。

---

## 5. 全体の「完了」定義と停止線

### Draft消費側の完了＝

1. T-01〜T-03・U-01〜U-02・V-01が両OSCIでsuccess。
2. 生成領域と著者領域の分離・著者編集の報告・保存競合の拒否・no-op zero writeが**すべて独立Expectedとして残っている**。
3. 引用の解決方針（T-02）が決まり、Draft引用が「解決した」と表示される経路が存在しない。

### 常に守る停止線（全トラック共通）

- **原文を勝手に整形・補完・正規化・再生成しない。** Save≠Format。SHO保存はMarkdown raw byteの保存のみ。
- **保存成功をTEIモデルへの取込み成功やAccepted Meaningの更新成功にしない。** `claims.teiModelIngested`は常にfalse。
- **推測で上書きしない**（ Occurrence・引用・モデル参照）。不明なら`unknown`／`indeterminate`。
- **再投影は著者文を上書きしない。** 生成領域内の著者編集は報告のみ。
- **A→B→A・同bytes別所在で旧Review・出典資格を自動復権しない。**
- **局部PASSを製品受入・Owner受理・完成へ昇格しない。** CI成功は「そのcommitの試験が再現された」ことのみ。
- **非公開path/count/添着byteをエラー・ログ・artifactへ漏らさない。**

## 6. 最初の3手（次実装者が最初にやること）

1. **T-03**（resume所見のenum化）— 相互CI（U-02）とTEI側C-1が依存する。小さく、他チケットの前提。
2. **U-01**（ローカル相互ランナー）— TEI側C-1のジョブ設計と対になる。`scripts/sui-sho-roundtrip-p0.cjs` を雛形にできる。
3. **T-02**（引用の関係）のOwner判断起案 — 実装より先に判断。T-01は判断に影響されず着手できる。

TEI側の段階2〜5（CRUD表・三要素分析図・仕様書・固定納品版）は、TEI repositoryの[TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md)が正本。SHO側は各段階のDraftを受領するだけ（新規Contractは作らない）。
