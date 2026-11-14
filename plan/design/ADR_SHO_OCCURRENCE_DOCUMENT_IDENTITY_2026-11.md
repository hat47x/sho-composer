# ADR: Occurrence / Document Identity for SHO G2（Owner代理判断・2026-11-11）

**2026-11-11 / Owner代理判断として採択（Owner本人の受領ではない）。** これは [A-04](https://github.com/hat47x/sho-composer/blob/feat/sho-g2-followup-20261111/plan/design/SHO_G2_NEXT_EXECUTION_TICKETS_2026-11.md) の決定案である。Ownerから「オーナー判断待ちは代行判断してください」の指示を受け、**(b)「IDを持たずbyte spanを都度解決」を採択する**と代行決定した。

**採択：案 (b)** — Occurrence は「現在の文書 bytes＋現在の選択 span＋観測時刻」の組として都度生成する。永続IDは発行しない。Review はその組に紐づき、組が変われば `stale`。「前回と同じ出現か」は判定しない。

**根拠**：SHOの現行契約は「raw bytes が正本」「保存 ≠ 整形」「不明は unknown」。IDを発行すると、その不明を「既知」に見せてしまい、別出現へのReview適用・別文書への出典引継ぎを招く。(a)は同一内容の別文書を同一視しA→B→Aで履歴を偽装する、(c)はStorage契約が必要で今は存在しない。

**撤回条件**：利用者が「前回レビューした出現を追跡したい」と明確に要求し、かつ誤継承を防ぐ設計が独立Expectedで示された場合。(a)/(c)を再評価する。

**このADRが採択されたことで実装すること**：永続Occurrence ID・Document IDは**実装しない**（＝現状維持）。`src/g2-references.cjs` の `id: 'ref-N'` はセッション内の連番であり永続IDではない、という注記を維持する。

## 1. 決定が必要な理由

現行の G2 実装（[PR #30](https://github.com/hat47x/sho-composer/pull/30)）は、文書の同一性を **raw bytes の SHA-256 と観測した `dev/ino`** だけで扱う。これは次の問いに答えられない。

| 問い | 現状 |
| --- | --- |
| 同じURLが2箇所にある。どちらの出現を前回レビューしたか | **答えられない**（ordinal は snapshot-local） |
| MOVE/COPY の後、同じ出現か | **答えられない**（byte span は変わる） |
| 外部Editorが往復編集した後、前回のレビューは有効か | **答えられない**（A→B→A は検出不能） |
| これは「別文書」か「同じ文書の別版」か | **答えられない**（同一bytes別Pathが区別できない） |

[#4](https://github.com/hat47x/sho-composer/issues/4) の DV-SHO-01/02 と FR-09〜11 は、この区別を要求している。一方で、**推測でIDを発行すると誤った継承**（別出現へのReview適用、別文書への出典引継ぎ）が起きる。

## 2. 候補3案の比較

| 観点 | (a) sidecar に content-addressed ID | (b) IDを持たず byte span を都度解決 | (c) 外部Storageの版token |
| --- | --- | --- | --- |
| 同一URL別掲載の区別 | ○ 出現ごとにID | ○ 選択時に span を確定 | △ Storageが持つ単位に依存 |
| MOVE/COPY 後 | ✗ Path派生なら失効。content-addressedなら同文書扱いだが**別文書の可能性** | ○ spanを再解決するので「別の出現」と正直に言える | △ |
| A→B→A | ✗ 内容同一なので同一IDに戻る。**履歴無変更を主張してしまう危険** | ○ 毎回「現在のspan」であり、過去の同一性は主張しない | ○ 版tokenがあれば区別可能 |
| 外部Editor往復 | ✗ 同上 | ○ | ○ |
| 実装コスト | 中（sidecar書式・移行・破損時の扱い） | **低**（既存 API のまま） | 高（Storage契約が必要） |
| 誤継承リスク | **高**（IDが「同じ」と言い過ぎる） | **低**（毎回未確認と表示できる） | 中 |
| 既存Issueとの整合 | [#18 OKF Concept ID](https://github.com/hat47x/sho-composer/issues/18) と衝突しやすい | [#4](https://github.com/hat47x/sho-composer/issues/4) の raw 正本と整合 | [#20](https://github.com/hat47x/sho-composer/issues/20) G3 と整合 |

## 3. 推奨: (b) を既定とし、(c) を将来の上積みにする

**推奨案（b）「IDを持たない」**

- Occurrence は **「現在の文書 bytes + 現在の選択 span + 観測時刻」** の組として都度生成する。永続IDは発行しない。
- Review は **その組に紐づく**。組が変われば Review は `stale`（現行 R07 の挙動）。
- 「前回と同じ出現か」は **判定しない**。必要なら人間が明示的に再レビューする。
- MOVE/COPY 後は、span が変わるので **自動的に関係が切れる**。これは機能ではなく**安全側の既定**である。

**理由**：SHO の現行契約は「raw bytes が正本」「保存 ≠ 整形」「不明は unknown」である。IDを発行すると、その不明を「既知」に見せてしまう。まず **不明を不明のまま運用できる**ことを製品価値にする。

**上積み（c）**：実Storageが版tokenを供給できる環境（[#20](https://github.com/hat47x/sho-composer/issues/20) G3）では、tokenを **Occurrence の同一性判定に使わない**が、**「内容が変わっていないこと」の表示**には使える。両者は別物として表示する。

**棄却する案（a）**：content-addressed IDは魅力的だが、(i) 同一内容の別文書を同一視する、(ii) A→B→A で履歴を偽装する、(iii) OKF Concept ID と概念が衝突する。**少なくとも G2 では採用しない。**

## 4. 実装上の帰結（採択済み）

1. `src/g2-references.cjs` の `id: 'ref-N'` は **セッション内の連番**であり、永続IDではないと明示する（現行コメントを維持・強化）。
2. `review.appliesToFingerprint` は **観測 digest** に紐づく（現行どおり）。span を記録する場合は `review.appliesToSpan` を追加するが、**同一性の主張には使わない**。
3. Document Identity は **Path + 観測 digest + 観測時刻** の組として Receipt に出す。`revision: 'unknown'` は維持。
4. 「同じ文書か」を問う UI は、**必ず `unknown` を既定表示**にする。

## 5. 撤回の判断基準

- **撤回して (a)/(c) を再評価**：ユーザーが「前回レビューした出現を追跡したい」と明確に要求し、かつ誤継承（別出現へのReview適用・別文書への出典引継ぎ）を防ぐ設計が独立Expectedで示された場合。
- **維持**：上記4点のまま、誤継承が起きないことを独立Expectedで示せる。

## 6. 状態

**採択（Owner代理）・実装変更なし。** Occurrence ID・Document ID の永続実装、sidecar、Storage版tokenの同一性利用は **NOT RUN**（＝このADRの採択事項）。Owner（[#4](https://github.com/hat47x/sho-composer/issues/4)）の本人受領はまだ。
