# Research Index：Markdown構文からの読み取り専用索引と資料選択の実証案

**日付**：2026-11-02
**状態**：Draft / Proposal。SHO製品実装・Node Parser・実AI比較・MMI統合受入は **NOT RUN**。
**Owner**：[SHO #7](https://github.com/hat47x/sho-composer/issues/7)（索引）、[SHO #8](https://github.com/hat47x/sho-composer/issues/8)（論文→設計）、[SHO #9](https://github.com/hat47x/sho-composer/issues/9)（比較）、[SHO #4](https://github.com/hat47x/sho-composer/issues/4)（Occurrence保存）。親計画 [#1](https://github.com/hat47x/sho-composer/issues/1)、別の合成縦断設計は [Draft PR #11](https://github.com/hat47x/sho-composer/pull/11)。

## 最小の製品価値

通常Markdownのリンク・見出し・入れ子リスト・短いメモだけで文献を整理できる。原文Markdown bytesを編集正本とし、構造の解釈を読み取り専用のProjectionとして比較する。PDF/本文取得、DOI登録、TEI接続、GraphDBを使い始める条件にしない。

試験材料は [RI-L0-01.md](./fixtures/RI-L0-01.md) と [RI-L0-01.expected.json](./fixtures/RI-L0-01.expected.json)。URLは例示用、通信しない。**保存・再開での原文保持**と**構造Projectionの一致**は別々に確認する。

## 構文の真の単位と識別の違い

CommonMark 0.31.2（https://spec.commonmark.org/0.31.2/）のListItemは複数Blockを包含でき、Linkはinline要素である。従って「ListItem1個＝論文1件」という単純な対応は成立しない。一つのListItemにリンクが2件あり得る。一方で、リンクが無いListItemは整理用のグループとして使える。

| 概念 | 観測する情報 | 自動確定しないもの |
| --- | --- | --- |
| 文書revision | 編集したMarkdown原文byteと版 | Preview・出典・説明の鮮度 |
| Container occurrence | Heading/ListItem、包含、順序 | List親子＝学術的引用・論理的依存 |
| Link occurrence | 所属ListItem・表示文字・解析された行・href | 同一URI＝同一原典版、別掲載＝別論文 |
| Resource candidate | Link先として提示された所在候補 | 原典のidentity・本文の実読取 |
| Typed scholarly relation（後段） | 明示されたcites、contrasts等と判断根拠 | 字下げだけから学術関係を作る |

入れ子判定は空白数だけの正規表現ではなく、MarkdownのBlock/List/ListItem構文を用いる。Node markdown-itのblock tokensとinline childrenを走査する方式が第一の比較候補。数式・Code・MMI Embedの役割分離はMMI #736の既存検討を再利用し、第二の万能Parserを先に作らない。

### 原文位置の限界

Markdown-itのblock tokenのline mapは**個々のinlineリンクの正確な原文byte位置をそのまま保証するものではない**。今回の期待JSONは1始まりの「リンクを含むBlockの開始行」「ListItemの開始行」までを期待に含める。精密なinline spanの実装は別途検証し、見かけ上正しい値を作り出さない。Markdownの参照型リンクでは、原文に書いた参照表現と解決されたURLも別である。

字下げ変更・コピー・移動で位置が変化する。source rangeやURL/content digestだけで永続的Occurrence同一性を確定しない。SHO #4の保存再同定で比較する。

## fixtureが示す反例と期待（全てSHO製品未実行）

| ID | 内容と観測 |
| --- | --- |
| IDX-A | 有効Link occurrenceは5件、異なるURL候補は4件。同一論文Aの別掲載2件を保持 |
| IDX-B | 補足Bは論文AのListItemの下にあるが、学術的引用関係はunknown |
| IDX-C | 参照型リンクBは先に現れた定義へ解決、後の重複定義から別Occurrenceは作らない |
| IDX-D | Code fence中の疑似リンクはLinkではない。未定義の参照型リンクもLinkとして確定しない |
| IDX-E | 同一ListItem内のCとDは2つのLink occurrence。「一項目一文献」の前提への反例 |
| IDX-F | Parseはread-only・無通信。URL/PDF取得・AI送信・コード実行は0 |
| IDX-G | ListItem移動・入れ子変更・複製後も原文を保持。新版Projectionと旧版の対象対応は独立に検証 |

**参考観測**：公開されたCommonMarkの動作を検討するため、手元のmarkdown-it-pyのCommonMarkモードでこの小fixtureのtokensを確認し、5 Link、codeと未定義参照の除外、親ListItem関係を観測した。これは**Python Parserの小規模な構文観測**。SHOのNode実装・実保存・実CLI・CI・精密なsource byte位置を検証したわけではない。

## 研究資料選択（Task-relative Research Slice）

利用者の自然言語の目的に対し、**document revision、選ばれたLink occurrence、先祖見出し/リスト、任意の利用者メモ、明示relation、未取得状態、選択理由、未選択範囲**を作業時に参照する。一時的なread-only情報であり、専用の永続Knowledge DBを要求しない。

資料取得は別Action、権限確認と実source bytes/locator/版・取得時点の観測を伴う。リンク一覧だけを入力としているとき、AIは「原典のアルゴリズムを確認した」と主張しない。外部AI送出はさらに別の資格を必要とする（SHO #6/#10）。原典に実際に書かれたClaimから設計・コード・検証へ進むのは#8の既存工程を使う。

## Plainテキストとの公平な比較

同じMarkdown全文をAIへ直接渡す条件と、**同じ原文**から読み取り専用に抽出したResearch Index ProjectionをToolで照会する条件を、#9のBR-1情報等価比較として観測する。

評価するのは正しい資料選択のprecision/recall、重要反例を含められるか、別Occurrenceの扱い、改版後の影響範囲、追加Tool・索引準備を含む総時間/トークン・人手費用。Plain側にも通常の検索・操作機会を与え、Indexed条件だけが追加の設計正解・論文Claimを持つ交絡を避ける。

Draft #11の公開例はOPEN設計確認に用いる。未知入力への汎化は#9のSEALED/METAMORPHICの別試験。アクセス隔離が未実証ならSEALEDと宣言しない。SHO #7単独の索引整理価値と、論文→コードの改善も別に評価する。

## 実施順と状態

1. **#7**：Node Markdown-itのtoken走査、5リンク期待、参照型リンク、code誤展開0と、実取得/送出0を確認。
2. **#4**：保存・再開・編集、コピー/移動、同URLの別Occurrenceの再同定を実証。
3. **#8**：目的に応じて必要資料を選択し、取得済み/未読を区別して設計工程へ渡す。
4. **#9**：同情報のPlain対照、選択精度/費用/欠落/改版耐性を実測。
5. **#6/#10**：取得・権限・外部送出の実消費を検証。MMI G0-0未通過はMMI統合経路の資格だけ制限。

この文書とfixtureは **計画と反証入力**。SHO公開schema、永続ID、第二Provenance SSOT、独自Host/Registry、コード実装、Meaning受理を新たに確定するものではない。
