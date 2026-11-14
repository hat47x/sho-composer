# SHO：TEI文書Draft・Source再束縛の後続実行チケット（2026-11-12更新）

**後続実装計画。Ownerの意味受理とは別。** 本文書は [merged PR #36](https://github.com/hat47x/sho-composer/pull/36)（`src/document-draft.cjs`・`bin/sho-doc.cjs`：TEI受理済みモデルのDraftを開き・編集し・保存・再開する）の**次の作業を、後続の実装者が順番に消化できる形**にした実行チケットである。契約の正本はTEI repositoryの[TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md)と[TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md](https://github.com/hat47x/tei-platform/blob/main/plan/design/TEI_SHO_DOCUMENT_DRAFT_NEXT_STAGES_2026-11.md)に置き、このrepositoryには複製しない。新しいGate名・第二正本・共通Host/Registryは作らない。

## 0. 現在地と主張可能な範囲（2026-11-12 GitHub基線）

| 統合済み・検証された経路 | なお実証が必要なこと |
| --- | --- |
| [SHO #30 merged](https://github.com/hat47x/sho-composer/pull/30)：Raw Draftの保存・競合拒否・再開、引用Register | 強いCAS/Root/Grant、Studio GUI |
| [TEI #4317](https://github.com/hat47x/tei-platform/pull/4317)と[SHO #36](https://github.com/hat47x/sho-composer/pull/36) merged：要素説明・CRUD表・三要素図・仕様書・frozen版のDraft受渡し・実CLI保存再開・相互CI | Source/Meaning全件取得、Model逆取込、Recipient Grant |
| [TEI #4467 merged](https://github.com/hat47x/tei-platform/pull/4467)：著者文を保持する再投影の5提案 | 自動マージ（意図的にしない）、現在の開示・業務受理 |
| [SHO #40 merged](https://github.com/hat47x/sho-composer/pull/40)：Windows Node24で子プロセスopen/resumeの限定性能測定 | Wails画面・全OSの製品適格・実Harness Session |
| [SHO #42/#45〜#48 merged](https://github.com/hat47x/sho-composer/pull/48)：Audience拡大、外部BのReceipt再生、同一Markdown別TEI Source/Targetの実CLI負例 | 実外部B Consumer呼出、元TEI Sourceの再解決、Recipient/Network Grant |
| TEI統合済み：[#4507](https://github.com/hat47x/tei-platform/pull/4507) Fingerprint入力非破壊・図Node制限、[#4514](https://github.com/hat47x/tei-platform/pull/4514) Source-only再資格、[#4513](https://github.com/hat47x/tei-platform/pull/4513) CRUD索引、[#4524](https://github.com/hat47x/tei-platform/pull/4524) 同Kind ID衝突 | SHOとの同一Attemptでの実Source再束縛、Owner意味受理は別途未実証 |

本書の旧T/U/Vチケットの「未実装」「先に着手」は**2026-11-11時点の履歴**として読み、現行作業は後掲§6・§7を優先する。特にSHO #48の `received`・`independentReread` はMarkdown payloadの再読取であり、元TEI Workspace/Subjectを再解決した証明ではない。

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
- **依存**：TEI側の段階3は#4317で実装済み。SHO #36の実Consumerで構造JSONを保存し、Source-only改版とAuthorityの現在資格を独立検証する。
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

### T-03 `resume` の所見の機械可読化（基線実装済み・回帰維持）

現行`resume`のStatusは5値（`intact`、`authorEditedGeneratedBlock`、`unterminated-occurrence`、`unterminated-end-without-begin`、`mismatched-end-marker`）。旧4値enum提案は履歴であり、現行の製品出力を4値へ再実装しない。

- **目的**：`resume` が返す`occurrences[].status`・`missingOccurrences`・`authorEditedGeneratedBlocks`を、**CIとTEI側reconcileが読める安定した形**にする（文字列の説明ではなくenum）。
- **触るファイル**：`src/document-draft.cjs`（status集合をexported constに）、`test/document-draft.test.cjs`。
- **最小実装**：`OCC_STATUS = { INTACT, AUTHOR_EDITED, UNTERMINATED, END_WITHOUT_BEGIN }` をexportする。`resume`はこれだけを返す（自由文を増やさない）。
- **独立Expected**：T-03a 全statusが閉集合であることをテストで固定。T-03b 未知statusを返す実装は失敗する。T-03c TEI側のreconcile（別repo）が同じ文字列を期待できることを、相互試験の期待値として文書化。
- **Done means**：T-03a〜cがPASSし、TEI側のC-1相互CIがこのenumを参照できる。
- **非目標**：診断文の自然生成・UI表示。

---

## 3. Track U：相互実証とCI（Owner：[SHO #19](https://github.com/hat47x/sho-composer/issues/19)）

### U-01 ローカル相互ランナーの常設化（実装済み・回帰維持）

`scripts/tei-sho-draft-roundtrip-p0.cjs`と`.github/workflows/sho-tei-draft-roundtrip.yml`はmainに存在する。旧チケットの「新規作成」は完了した履歴として扱い、現在のPin/実結果に対して再試験する。

- **目的**：`scripts/sui-sho-roundtrip-p0.cjs` のパターンを真似て、**TEI CLI（pinしたSHAでbuild）→ 本repoの`bin/sho-doc.cjs` → TEI CLI reconcile** を一括実行するローカルRunnerを置く。ローカル実証を再現可能にする。
- **触るファイル**：`scripts/tei-sho-draft-roundtrip-p0.cjs`（新規）、`test/tei-sho-roundtrip.test.cjs`（opt-in・**通常CIはskip**）。
- **最小実装**：TEI checkoutの絶対Pathを**必須引数**で受け取り、`go build ./cmd/tei`→合成Workspace生成→`sho-doc open/save/resume`→`tei model document-reconcile`を順に実行。成功時のみJSON receiptを出し、一時ファイルは消去する。TEIのGit root・tracked clean・HEAD一致を**Producer起動前に**確認する（`scripts/sui-sho-roundtrip-p0.cjs` の恒等ゲートを踏襲）。
- **独立Expected**：U-01a 引数省略・相対Pathでは実行しない。U-01b 偽TEI checkout（HEAD不一致・dirty）を起動前に拒否。U-01c receiptは`teiModelIngested=false`・`acceptedMeaningUpdated=false`を保持する。U-01d 通常CIではskip（非SkipPASSをローカルの合否と別に数えない）。
- **Done means**：U-01a〜dがPASS。**このRunnerのPASSを製品受入にしない**。
- **非目標**：ネットワーク越しの連携・外部配布・Owner受理。

### U-02 CI上の相互実証（TEI側ジョブと対／既存試験維持）

`test/sho-doc-cli-contract.test.cjs`はmainに存在する。現行ReceiptとStatusを退行させない。

- **目的**：TEI側のC-1（相互CI）がSHOをpin SHAでcheckoutしてround tripを回る。**このrepo側でやることは、pinされたSHAで動くことを確認するテストと、破壊的変更を検出する契約試験**。
- **触るファイル**：`.github/workflows/`（契約試験のみ。相互ジョブはTEI側が持つ）、`test/document-draft.test.cjs`。
- **最小実装**：`bin/sho-doc.cjs` の**入出力契約**（サブコマンド名・flag名・receiptの必須キー・status enum）を固定する試験をCIに含める。TEI側がこの契約に依存するので、破壊的変更はこの試験で落ちる。
- **独立Expected**：U-02a flag名変更・receiptキー削除でFAIL。U-02b 通常の内部変更ではPASS。U-02c Windows/Ubuntuの両方。
- **Done means**：U-02a〜cが両OSCIでsuccess。
- **非目標**：このrepo側でTEIをbuildする（二重にしない。TEI側のジョブが真実）。

---

## 4. Track V：TEI Studio組込みの準備（Owner：[SHO #19](https://github.com/hat47x/sho-composer/issues/19)／TEI [#1824](https://github.com/hat47x/tei-platform/issues/1824)）

### V-01 部品境界の明確化（子プロセス限定測定済み／実GUIは別）

[SHO #40](https://github.com/hat47x/sho-composer/pull/40)でWindows Node24の限定測定済み。ここでの未測定は全OS・実Wails GUI・資格／失敗境界についてである。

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

## 6. 次の3つの製品間実証（2026-11-12更新）

1. **QH-08 / 元TEI Source・Targetの実再束縛（最優先）**：公開合成WorkspaceとTEI Product `ReadWorkspaceSubject`／`LocateWorkspace`の実Readを用い、同じAttemptでHandoff宣言と実Source IndexのKind/ID/Root/Source Revision/Scopeを**独立に**照合する。現行[SHO #48](https://github.com/hat47x/sho-composer/pull/48)のQH-07票は`target.kind=data`・`tei://public-fixture/source-a...`という**合成宣言**で、実TEI Readerの`sourceindex.Subject.Kind=semantic-data`・実Workspace fileを束縛したものではない。`data`→`semantic-data`の対応がTEI Ownerの実契約で資格化されるまでは**変換せずunresolved**。#48 A/B/Cのpayload同SHA負例を再利用する一方、QH-08の正例には実Workspaceの`semantic-data:sales.order`を明示し、想定Source/Revisionと実Reader返却、Required参照が一致する範囲だけ合格とする。SHO本体の`originalSourcesRead=false`を任意にtrueへ上書きしない。
2. **QH-09 / 問い相対のRequired対Actual閉包**：同一Subjectでも要求が「一要素の存在」「全Relation/CRUD」「不存在」「権限付き更新」で異なる。問いごとのRequired Source/Relation/Rule/Provider・実ReadSet・実Consumer受領・現在Scope/Grantを別列で対照する。partial・0件・未解決・同名別Root・Source-only改版・A→B→Aを同一PASSへ潰さない。単純なMarkdown作業はTEIなしで継続できる。
3. **QH-10 / 実外部Consumerの再生と開示資格**：SHO #47の「B側JSONを再利用してもA/B Receipt一致が成立する」反例を使い、当該AttemptでBの実Tool/Consumerが動いたことをHost側の実観測（実Process/Tool call/同一Payload再Read）と照合する。単なるBが返したJSON、Producerの`productSkill`宣言、Audience文字列、Pinの選択意図を資格証明にしない。実外部HarnessはTAI Ownerの独立Gateで検収する。

完了時は `Required / Actually Loaded / Source Qualified / Delivered / Consumer Invoked / Current Disclosure / Independent Expected` を**試験票**に並べ、対象HEAD、実Toolと回収したReceipt、NOT RUN部分を明記する。これは新公開Schema・共通Session Storeではない。

## 7. 横断の引渡し・合否条件（新しい正本を作らない）

| 反例／観測 | 明示する合否と停止線 | 既存Owner |
| --- | --- | --- |
| 同一Markdown・同一Target ID・異なるTEI Source/Root | SHO payload受領は成功可。しかし元Sourceが未読込ならSource資格はunknown。別Root・同Revision digestだけで同一視しない | SHO #6/#19、TEI #2620/#3262、実ReadはTEI Owner |
| Handoffの`target.kind=data`と実TEI Productの`semantic-data`を字面だけで等価とみなす | 実Qualified Kind Mappingが無い間はunresolved/unsupported。`tei://public-fixture`という合成locatorを元Source実Readの証拠にしない | SHO #48／TEI #2620/#3262（Source Owner） |
| 同じRawなのにTarget IDを別Subjectへ変更 | Raw SHA一致でも意味対象の再Bindingは不可。同一Source offsetの別Subject・多重Relationも同様 | [TEI #4504 merged](https://github.com/hat47x/tei-platform/pull/4504)／[TEI #4515](https://github.com/hat47x/tei-platform/issues/4515) |
| 三要素図のAuthorityだけ改版、またはJSON整形のみ | [TEI #4514 merged](https://github.com/hat47x/tei-platform/pull/4514) のSource-only staleを受け、SHO著者文を自動上書きせず表示/Review適格を再確認 | TEI #4475／SHO #6／#19 |
| Bから同じReceipt JSONが再生される | Receipt byte一致はPASS可。ただしB実Consumer実行/Source再Read/Replay排除は未成立 | [SHO #47 merged](https://github.com/hat47x/sho-composer/pull/47)、TAI #168/#271 |
| Audienceだけ拡大される／公開Slice同一で秘匿世界だけ変化 | Host/Recipient拒否を実観測しない限り開示許可を主張しない。秘密側Count/診断/ログ/Tooltipも公開差分で比較 | [SHO #42 merged](https://github.com/hat47x/sho-composer/pull/42)、TEI #2516、TAI #271 |
| TEIモデルDraft→SHO Save/Resume→TEI再投影 | 著者の編集、Source/Generator版、現在Grant、Owner意味受理を別に保つ。[#4467](https://github.com/hat47x/tei-platform/pull/4467)の提案を無承認の実更新へ昇格しない | SHO #4/#6/#19、TEI #4317/#4467 |

実装順は**既存の実Readerを使うHeadless Source再束縛→Question closure→SHO保存/再投影→実Studio Pin/外部Harness**。高頻度の文章編集Hot PathにTEI/OKF/KON/AIの接続を必須としない。新Resolver/中央Registry/別CRUD Generator/第二意味正本/独自Harness Hostは導入しない。

**本追補の状態**：既存mainのソース、マージ済みSHO #42/#45〜48、TEI #4507と現在Draftを照合した計画変更。QH-08〜10の新たな実TEI Source/Target E2E、実OS/Network Grant、Studio GUI、正式OwnerのMeaning受理はNOT RUN。
