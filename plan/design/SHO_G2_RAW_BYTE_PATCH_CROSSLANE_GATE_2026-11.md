# SHO M0-G2：原文byteに基づく局所Patchの最小境界とTEI/SUI/OKF受領計画

**2026-11-08 / Draft・Owner未受理。** [SHO #4](https://github.com/hat47x/sho-composer/issues/4)のSource Fidelity、[#16](https://github.com/hat47x/sho-composer/issues/16)の実G1b Reader、[#19](https://github.com/hat47x/sho-composer/issues/19)の共通Document Surface、[#20](https://github.com/hat47x/sho-composer/issues/20)のPortable Vault、[#18](https://github.com/hat47x/sho-composer/issues/18)のOKF交換、[#8](https://github.com/hat47x/sho-composer/issues/8)/[#9](https://github.com/hat47x/sho-composer/issues/9)の研究→設計→試験を**単一の誤解されない入力・受入契約**で接続する。各既存Issue/TEI側の正本を置き換えない。

## 0. 今ある証拠と、現在の推奨作業

| 範囲 | 現状から言えること | 言えないこと |
| --- | --- | --- |
| **G1b Reader** | 現行SHO mainにはread-only `src/g1b-reader.cjs`/CLI/Testが存在。構文LinkやSource raw sha/profileを返す。 | 高精度UTF-8 inline byte-span、未定義参照完全列挙、Editor dirty buffer/Writer/Meaning。 |
| **R17-03** | [SHO Draft #22](https://github.com/hat47x/sho-composer/pull/22)はPOSIX FIFOを実子CLIで有界拒否し、Ubuntu17/17、Windows16/16＋POSIX1 SKIP。 | mainへのFIFO修正統合、Windows特殊File/Root/TOCTOU、全入力の安全性。 |
| **SUI→SHO** | [SHO Draft #21](https://github.com/hat47x/sho-composer/pull/21)は固定SUI出力raw 354byteのReader検証・Producer起動前の偽Checkout拒否を実CIで確認。 | SUI実Producerが実File生成→SHOがその**同じ物理File**を読んだ一連のH1。通常CIはSKIP。 |
| **TEI設計Context/Plugin** | [TEI merged #3354](https://github.com/hat47x/tei-platform/pull/3354)は限定3 Rule/Relation/Sourceの実CLI観測。[#3300](https://github.com/hat47x/tei-platform/pull/3300)はAuthoring ScopeのProvider経路不接続を設計上明示。 | 三視点図面・CRUDの意味的完全性、SHOに渡した実byte・実選択Plugin Invoke。 |
| **OKF** | [TEI Draft #3329](https://github.com/hat47x/tei-platform/pull/3329)はOKF v0.2派生BundleのFixture/導入順を提案。SHO #18/#20が交換とVaultの境界を担当。 | F0検証、Knowledge BundleのRequired完全受領、Writer/Owner受理。 |

**主導線**：既存G1bで実入力raw bytesを検証し、**Writerを作る前に**そのraw bytesへ狙った範囲だけPatchできるかを独立に再現する。File Writer/TEI/OKFの役割を最初のPatch計画の成功で昇格させない。

## 1. 新しい最小試行 G2-P：pure Source Patch Planner

`experiments/g2_byte_patch/plan.cjs` / `plan.test.cjs` を、**製品APIではないtest-only候補**として置く。型付け/文書Metadata/Writer/Source Authorityを新規に定義しない。

- 入力：**実Sourceのraw UTF-8 Buffer**、そのbase sha256、**独立に解決した明示byte開始/終了位置**、expected old bytes、replacement bytes、max byte上限（既定2MiB）。
- 実行：SHAとexpected片断片を照合。Byte spanがUTF-8 scalarを分割しないこと、元/後byteがstrict UTF-8であることを検証。prefix/suffixをbyte一致で保つ。生成候補とdigest/changedフラグを返す。
- 出力：**メモリ上の候補のみ**、`effect=none-planner-only`、`sourceRevision=unknown`。File書込み・rename・fsync・実CAS/lock・Review採用・OS権限・AI外部送出は**一切実行しない**。
- no-op：入力base/expectedを検証した後、replaceがoldと同一なら `changed=false` と元bytes等価の候補。**製品Saveが実書込みゼロであった証拠ではない**。
- 重複・非同定：同じURL/fragmentが2箇所あっても明示spanの1箇所のみ。**G1bが返すline/ordinalをbyte spanへ自動変換しない**。Production Occurrence/Source revision/Grantがない段階ではcallerの実編集資格は`unknown`であり、Writerへ直結してはならない。
- 旧版/ABA：実際のraw SHAと異なるbaseは `stale-base`で拒否。同じSHAでA→B→Aした履歴の存在は検知不能で、Storage version/fenceの代用にならない。
- 長大/未知：Outputが上限超なら拒否、既存未知Markdown/Graphviz/HTMLコメントは字句解釈せずraw保存。Invalid UTF-8の意味推測や受け入れはしない。

### 期待とテストの区別

| 試験 | 独立Expected／意図 | 成功が証明しないこと |
| --- | --- | --- |
| **P01〜02** | 固定RI-L0-01の第二掲載メモのみ差替え、同文言2出現でも明示byte-spanのみを変更 | G1bが位置を自動推定した、永続Occurrence IDを得た |
| **P03〜04** | No-op候補同bytes、BOM/CRLF/LF混在/コメント/未知Fence/EOF保持 | 物理Storage Save(no-op)でwrite0、Save/Reopenの成功 |
| **P05〜06** | 絵文字でUTF-16位置とraw byte offsetの相違、UTF-8の途中切断を拒否 | 全Markdown Syntaxに対する安全な逆写像 |
| **P07〜09** | 古いbase・異なるexpected・範囲外を拒否、明示0byte位置の挿入は可 | 複数Writerのrace保護、ABA無し |
| **P10〜12** | Invalid UTF-8・過大入力/Output・block lineのbyte-span誤用を拒否 | 巨大Workspace全体のメモリ/CPU/OS閉包 |
| **P13〜14** | 履歴A→B→Aの不明性を維持、入力型や上限の異常はtyped error | 前段で正しいRoot/Grantを選択した、出力を採用して良い |

テストFixtureは独立に持ち、期待結果は元文書の`Buffer.replace`相当の明示した部分変更、前後byte不変、typed errorで確認。**同じPlannerの出力を独立Expected生成関数として使わない**。

## 2. 設計上の3つの独立性：Source・意味・Presentation

| レーン | 主なOwner | SHOが扱ってよいもの | SHO単独で主張しないもの |
| --- | --- | --- | --- |
| **Authoring Source** | SHO #4 / Filesystem・利用者 | Markdown原文bytes、明示版・編集候補・実Save/再読取、添付Rawの所在 | 無断構造化・型付け・Source意味の確定 |
| **Semantic/Relation** | TEI Modeler/Plugin、SUI Item/Structure、各Owner | 明示的に渡されたData/Function/Businessのread-only文書/図/CRUD **Projection** | 図の見た目/Markdown階層からTEI Graph Relation・CRUD証拠を発明、TEIへの無断逆書戻し |
| **Presentation/Exchange** | SHO Renderer、SUI Canvas Occurrence、OKF交換Owner | 一つのSubjectを複数Canvasに表示、通常Markdownを初期収容、明示したOKF派生Concept Bundleを受信 | Canvas Occurrence=NをSource Document=N、OKF BundleをPlugin BOM/Runtime Receipt/Meaning受理と同一視 |

**Canvas分割**：利用者が巨大なCanvasを分けてもItem Subjectを複製しない。Canvas中の座標・表示GenerationとSHO Documentの元raw digestは独立。未分類Raw/巨大Assetは**そのまま置く／開いて読む**ことを許し、自動Card化・Task/Event/Action意味を強制しない（[SHO #19](https://github.com/hat47x/sho-composer/issues/19)）。

**三要素図／CRUD**：TEIからFunction/Business/Dataの各DiagramやCRUDクロスリファレンスをSHOの図・表へ出す場合、`Model Subject/Revision + Source Snapshot/Identity + Relation/Role/Grain/Direction + generated artifact bytes + Renderer/Parser profile`を別欄で束縛し、実Sourceからどこまで観測したかを明示。SHOのMarkdown編集からTEI意味変更へ逆写像するには対象を一意に特定した既存TEI Writer/Owner受理が必要。**SHOの図面WriterをTEI図面正本として並立させない**。

**Plugin/能力選択**：CatalogやCapability宣言、selected Provider、actual invoked implementation、実Consumed Input、効果/Receipt、現在のQualificationを混同しない。TEI merged設計の本来のService CarrierのScopeにSHO側独自Hostを新設しない。read-only表示であっても明示出力flagによるFile effectがあり得るので、表示文字列だけで副作用ゼロと断定しない。

## 3. 実行優先順位（既存Issueに収める）

| 次段 | 独立受入 | Owner／現状 |
| --- | --- | --- |
| **G2-P（今回）** | Raw UTF-8限定PlannerのP01〜14を両OSで実行。原Reader G1b回帰も同じCIに含め、固定HEADを記録 | SHO #4/#16。本PRの実験のみ、採用未定 |
| **G2-W（次）** | 実Editor/CLIがどのSource/版/byte-spanを解決したか→局所Patch候補→User可視diff→既存Writerへの保存→**閉じる→再開→実readback**を別の独立Expectedで照合。no-op Saveでは実write0。部分File/exit非ゼロの実副作用を監査 | SHO #4/#3。未実装 |
| **G3-F（並走）** | Vault/Obsidian/クラウド同期待ちで、FileのWrite ACKと必要Bundleの全Receipt/Consumer可読性を別に判定。Root混在、欠落、online-only、A→B→Aを拒否/unknown | SHO #20/#18。試験未実行 |
| **G4-C（並走）** | SHO ReaderとTEI Studio Document Surfaceの**同一raw実Read**、実Provider選択/Invoke/Source/Scope/結果の一致・不一致、三視点Diagram・CRUDの用途相対Required | SHO #19 / TEI #3300 #3330 #3354。実二Consumer/図面E2E未実施 |
| **H1（独立）** | SUIの真正Producer HEADを固定し、**その実Producerが作った同じ物理File**をSHO G1b CLIが受領。Windows EOL、異Checkout拒否、Required vs Actual Receiptを確認 | SHO #21 / SUI #3397。通常CIでは実H1 SKIP |
| **PP / Benchmark** | L0〜L4、P0〜P6、Benchmark P0〜P3をOwner受理済みD02対応表の直交軸として扱い、通常Markdownにも**同じ原文/Source/Tool/予算**を渡す。保留/根拠不足の断定/過剰拒否を独立採点 | SHO #7/#8/#9/#11。AI/Target実計測なし |

**リリース・Claim ceiling**：G2-Pの成功は純粋な局所bytes操作だけの資格。G1b Reader/元Source/Storage revisionやAuthorityの適格性を増やさない。TEIのMeaning受理、OKFのF0／Required閉包、SUI/SHO実H1、Browser/外部送出、Knowledge Bundle、独立Business Oracle／Target生成はすべて別証拠。主張に必要なRequiredを用途・Claim・Revisionごとに定義し、不足はunknown/部分結果として示す。適切な保留まで一律に失敗としない。

**保留する方式決定**：共通Host/Registry・第二Canonical/Meaning正本・汎用Writer/Storage/分散Tx・永続Occurrence ID・任意Markdownへの万能CST変換・SHO専用Plugin Runtime。必要な実契約が測定されてから、既存TEI/MMI/SHO/SUIのOwner間で方式を決める。
