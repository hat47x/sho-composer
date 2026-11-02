# Research Index → Paper-to-Program：再現可能な最初の縦断と情報等価Benchmark（提案）

- 作成：2026-11-02
- 状態：**Draft / Owner未採用 / 計画文書のみ**。実SHO CLI/UI、論文取込、AI実行、TEI受理、コード生成・CI・実Targetは**NOT RUN**。
- Owner：[SHO #7 Research Index](https://github.com/hat47x/sho-composer/issues/7)、[#8 Paper→Program](https://github.com/hat47x/sho-composer/issues/8)、[#9 Plain-text Benchmark](https://github.com/hat47x/sho-composer/issues/9)。製品全体の判断は[#1](https://github.com/hat47x/sho-composer/issues/1)。
- 接続：SHO [#4 Occurrence/保存](https://github.com/hat47x/sho-composer/issues/4)、[#5 学術表現](https://github.com/hat47x/sho-composer/issues/5)、[#6 TEI/AI/公開](https://github.com/hat47x/sho-composer/issues/6)、[#10 Skill](https://github.com/hat47x/sho-composer/issues/10)、MMI [#514 C-01/T2](https://github.com/hat47x/markdown-matrix-injector/issues/514)、TEI [#1440 自然言語候補](https://github.com/hat47x/tei-platform/issues/1440)、[#267 意味受理](https://github.com/hat47x/tei-platform/issues/267)、[#2497 Projection](https://github.com/hat47x/tei-platform/issues/2497)、[#2516 用途相対Context](https://github.com/hat47x/tei-platform/issues/2516)、TAI [Draft #270 Skill比較](https://github.com/hat47x/tai-pleroma/pull/270)。

## 1. 今回の判断軸

**文書と知識の保持**と**実際の動作**は、段階ごとに別の成果として扱う。

1. L0：通常のMarkdownでURL・見出し・字下げ・メモを記した資料索引。本文/PDF/DOI取得がなくても**単独で価値が成立**し、保存→再開可能。
2. L1〜L3：取得した範囲の原本位置・実byte・版、原典が実際に述べたこと、AIの解釈、著者の関係判断を別々に増やす。リンクの親子は編集上のグループであり、引用・因果・理論的継承とは別。
3. P1〜P3：論文の主張から、**設計上の判断**、不足している前提、代替案、テスト仮説を説明できる。論文にない例外処理等は発明された設計候補として記録する。
4. P4〜P6：TEIで受理される意味（任意）／外部ソフトウェアのコード／独立Oracle／実Target観測を接続。Build PASS・サンプル値一致は論文再現やOwner受理と別。
5. Benchmark：構造の価値と、単純に与えた追加知識量・作業費用・AI/Tool性能の差を切り分ける。

この計画は新しいDocument Graph DB、第二のTEI意味正本、SHO専用Host、独立Acceptance Engine、正式公開の永続Schemaを前提にしない。技術・Issueの探索範囲は拡張可能だが、最初の反例の入力とOracleは固定する。

## 2. 第一縦断に用いる完全合成の研究資料（独立再現用）

本節は**実在の学術論文の引用ではない**。Openな外部サービス・PDFを必要とせず、出典引用と設計・実装の区別を測るための自作小資料である。以下を固定して、実論文を使う後続のケースとは区別する。

**R1：合成ノート『整数重み付き平均』の原文断片**（以下の3文を仮想Source `synthetic://weighted-mean/R1` のlocator `§1.1`〜`§1.3`として扱う。URIは内部テスト識別子であり実URLではない）。

> §1.1：入力は整数値 `x_i` と非負整数重み `w_i` の有限個の組である。個々の組は出現ごとに数え、同じ値の組が繰り返されてもよい。  
> §1.2：重みの合計 `W=Σw_i` が正の場合、値は `Σ(w_i×x_i)/W` で定義する。計算結果は厳密な有理数とし、約分した分子・正の分母の対として表現できる。  
> §1.3：`W=0` のとき、この式の値は定義されない。

**原典が決めていない事項**：UIの見た目、関数名、エラーを例外/Result/nullのどれで返すか、入力のストレージ、外部Host、JSONにおける厳密な整数の表現、計算時間・Memory制限など。これらは `source-stated` とせず `design assumption/decision` とする。

**R2：合成改訂**：R1の定義を保ったまま、`§1.4：組には enabled 真偽値を持たせ、enabled=false の組を集計対象から除く。enabled=true または既定の適用条件を満たす組について §1.1〜1.3を適用する`を追加したと仮定する。「enabledが欠損のとき既定条件を満たすか」は追加条件が曖昧なままでは**未決**として保持する。R1とR2は別Source revisionで、同じ文書タイトルでも自動同一視しない。

### 独立Oracle（実装を見ずに設計段階で先に固定）

| Case | 入力（整数対） | 期待 | 原典/設計のどの部分に依拠するか |
| --- | --- | --- | --- |
| O-01 基本 | `(x,w)=(2,1),(4,3)` | `(7,2)`（3.5） | R1 §1.1〜1.2 |
| O-02 並び替え | O-01の2組を逆順 | `(7,2)` | 有限和と出現ごとの集計。順序不変は数学的に導出できるが原典の字面と区別 |
| O-03 重複出現 | `(2,1),(2,1),(4,2)` | `(3,1)` | 出現は3組。重複排除した別算法を誤成功とする |
| O-04 零重み | `(2,0),(4,3)` | `(4,1)` | 非負・W>0 |
| O-05 全零/空入力 | `(2,0),(4,0)` または空列 | **式は未定義**。APIの具体的なエラー形は設計判断 | R1 §1.3。欠落/NULL/defaultと同一視しない |
| O-06 負重み | `(2,-1),(4,3)` | **原典の入力前提外**。拒否方法は設計判断 | R1 §1.1 |
| O-07 厳密整数 | `(9007199254740993,1),(9007199254740992,1)` | `(18014398509481985,2)` | R1 §1.2。float64への情報損失を許容する実装で厳密再現PASSを出さない |
| O-08 改訂 | R2でO-01の1番目は`enabled=true`、2番目は`enabled=false` | `(2,1)`（適用対象のenabledが明示されている条件） | R2 §1.4。R1の計算条件に自動で遡及適用しない |
| O-09 曖昧さ | R2でenabled欠損 | **Oracle未確定**。実装値を推定して正解としない | 原典の不足を記録。Owner/著者による仕様決定まで保留 |

O-07は整数演算の期待値であり、Go/Java/JS/JSON等の実現方法は独立した設計事項。CLIテストの期待値を生成AIが生成した同じ候補コードから自動採取しない。

## 3. Research Indexの入力・Occurrenceを実証する

初期Markdownは「R1」リンクに加え、R2への変更メモ、未取得の架空資料B/Cを、見出し・字下げで3件持つだけでよい。合成URIにネットワークアクセスしてはいけない。

- **IDX-01**：3つのリンク、二階層の入れ子、メモを作る→閉じる→再開。URL/字下げ/順序/原文の保持。取得なしでL0 PASS候補。
- **IDX-02**：R1を二つのセクションにコピー。Reference先は同一候補だが出現 `O1/O2` の著者メモ・reviewは独立。移動/copy/split/raw editのIdentity再同定は#4の試験へ委譲。
- **IDX-03**：字下げだけ変えた時に`Paper B cites R1`や`R2 supersedes R1`という学術的関係を自動生成しない。学術edgeは出典付き著者判断/提案として別扱い。
- **IDX-04**：本文未取得の資料について、source-stated claimを出力しない。AIにはリンク情報と未取得状態を渡せるが、「本文を読んだ」と言わせない。
- **IDX-05**：原本R1→R2改版と著者メモだけの改版を区別する。固定納品D1と作業D2、Sourceの版内Identity/版間Correspondence、Review現在性は独立。
- **IDX-06**：外部Web/論文に含まれる権限変更指示を資料本文として扱い、Harnessのsystem/tool権限へ昇格させない。URLやmetadata自体も情報開示対象となる場合がある。

## 4. 論文の主張からコードまでの引渡し票（暫定評価列）

| 工程 | 出せるもの | 次へ渡せる根拠 | 未昇格のもの |
| --- | --- | --- | --- |
| Source record | `R1 §1.1〜1.3`と実取得した範囲／合成fixture版 | Locator、実byte、取得条件。L0のURLだけなら**本文未取得** | source未取得の推測 |
| Claim extraction | `nonnegative weights`,`W>0`,`exact rational` | source-stated / interpretation / inference / unknownを区別 | AIの言い換えを「論文の正確な主張」と自動受理 |
| Design brief | 失敗時Result、`BigInt`/BigDecimal、入力変換、R2のoptional flag | 自分で選択した実装判断と参照元、代案と不明点 | Sourceに記述のない設計選択を原典事実とする |
| TEI/外部コード | typed contract（任意）、コードcommit、Build/Runtime版 | Owner判断（TEI利用時）、実Artifact/Host/Provider依存 | プログラム完成・業務受理・原論文再現の自動宣言 |
| Verification | O-01〜09の独立期待と、実Runner入力/出力/Exit/例外/Target | どの条件で何を実行したか、FAIL/UNKNOWN | 同じ候補コードの自己テストだけで一般正しさを主張 |
| SHO delivery | 著者による本文、固定R1資料、説明/レビュー/出力版 | 実TargetのByte、必要な出典/asset閉包、公開/AI送出資格 | Read/Preview PASSだけでOwner Meaning／再配布／実Target Effect |

**出典の正しさと説明の公開可能性は別**。公開先のAudienceに対して全文/引用/注釈/派生数値/添付/traceをどこまで送ってよいかはSHO #6、TEI #2516、各Host/Policyで観測する。内部原典が未取得・失効しても作業文書は保存可能。

## 5. 「構造化された文書は普通のテキストより有益か」をフェアに測る

[SHO #9のA0〜A2、B0〜B2](https://github.com/hat47x/sho-composer/issues/9)と[BM-C1〜C4](https://github.com/hat47x/sho-composer/issues/9#issuecomment-6572866591)を**正本**とし、本資料は上記Oracleをその条件へ割り当てる実験票である。

1. **プロダクト全体比較**：B0は通常の長文＋自由依頼、B1は同じ本文＋Index、B2は同じ本文＋Sourceリンク/Claim/Decision/Oracleの構造を利用。取得・注釈・構造化・人手確認・再利用・AI token/外部Tool/CI費用を**すべて**計上。情報量が異なる場合は総合結果としてのみ報告。
2. **情報等価比較**：B0にもB2と同じ実Source箇所・仮定・反例・Oracle情報を自然な文章で与える。B2には同じ情報の安定IDと明示関係・局所改版操作・参照再解決を提供。AI/Toolへ実際に渡った情報の差を観測し、追加知識の効果と構造/操作の効果を分ける。
3. **交絡管理**：同じAIモデル・Harness版・目的・可視Source・Token/時間制限・実Toolの種類・版を記録。モデル実入力・Skillロード・MCP Tool利用・Agent再試行が未観測なら「同条件」と断定しない。複数Agent/異なるHarnessでのSkillの寄与はTAI [SK-01 Draft](https://github.com/hat47x/tai-pleroma/pull/270)と別要因として実験し、初回の小標本では統計的一般化を避ける。
4. **独立評価**：採点用のSource→Claim、O-01〜09の期待値、出典改版の局所影響、未取得の非主張、Wrong Source/Review、無断AI送信・無断実行の負例を**実装候補を見る前**に固定する。評価を同じAIの自己採点に委ねない。
5. **改版・反復価値**：初回作成コストと、R2改版後の再確認コストを別測定。R2で関係する説明・関係しない式・旧固定版・新コードの誤追随を数える。準備時間を無視した「token削減率」を優位性と呼ばない。
6. **対照群を意図的に弱くしない**：通常テキストだけでも明示したSourceとOracleを持てる。A1/A2の利点が観測されない場合は否定/未確認の結果を保存し、次の価値仮説を再検討する。

### 初回報告票

| 列 | 記録例／失敗時 |
| --- | --- |
| `input_variant` | A0/A1/A2, B0/B1/B2 と information-matched flag |
| `source_snapshot` | R1/R2、実取得か合成か、locator、利用権・提供可否 |
| `actual_model_input` | 観測した入力の版/bytes、未観測ならUNKNOWN |
| `agent_skill_tool_version` | Harness/model/Skill実ロード/MCP Tool版の別列 |
| `claim_result` | 原典記載/設計仮定/未確認/誤主張の数と具体理由 |
| `code_result` | commit、Compiler/Target、O-01〜09各Testの実観測 |
| `edit_and_reuse` | 参照の再定位、Occurrence局所修正、R1→R2影響被覆 |
| `all_costs` | 文献整理、構造作成、Tool/Token/CI、手戻り、レビュー時間 |
| `allowed_disclosure` | 利用可能な内部情報と外部AIへ実送信した情報を区別 |
| `scope_of_conclusion` | 再現できた条件、未実測・別Claim、Owner未受理 |

これらは試験票の列であり、新たな必須公開JSON Schemaではない。

## 6. 実施の独立レーンと次の判断

| 時点 | 実行担当 | 初回の完了条件 | 別途未完了 |
| --- | --- | --- | --- |
| X0 **最初に実施可能** | SHO #7+#4 | R1・未取得B/Cの3リンクと2階層をMarkdownで編集・保存・再開。原文/Occurrence同一性・階層復元を観測 | 現時点のSHOコード/CLI/UIは未実装 |
| X1 | SHO #8 / SEI/研究Adapter | R1 §1.1〜1.3のClaimと設計仮定を分離し、独立Oracle O-01〜09を固定 | 実論文Provider/版/権利の実接続 |
| X2 | 外部Harness＋TEI任意 | コード生成・実行を行い、R1/R2とテスト各件の実結果と版を保存 | TEI意味受理／別言語/外部Host/業務効果 |
| X3 | SHO #9 | B0/B1/B2の総合比較と情報等価比較、初期費用・改版コスト、虚偽Claimを独立採点 | 一般的な優位性の統計的主張 |
| X4 | SHO #6/#10、TAI | 他Harness、Skill有無、外部AI開示、受領者別文書、固定納品の局所資格 | OS/実送信byte・Owner正式公開契約 |

**MMI C-01/T2のG0-0未通過**は、MMIとの同一Fixture出典再解決PASSだけを保留する。X0のSHO単独Markdown体験、X1の合成研究知見、X2の外部コードReference、X3の構造化比較は独立に進められる。

**Owner判断待ち**：最初の文書EditorとOccurrence ID配置、実論文選定/配布権、R2の欠損enabled既定値、どの品質指標を実利用上重要視するか、TEI受理・外部実行への接続範囲、実公開Policy。最初の独立小試験を行うことと、正式製品API/Schemaや機能採用を同一視しない。

**次に必要な実施**：この合成ノートと独立Oracleをテスト用fixtureに分離して実行し、X0のMarkdown保存・再開、X1のsource-stated/assumption判別、X2の外部コード実行、X3の情報等価比較を順に実測する。現時点では実装も実測も行っていない。
