# G2-W2 Save As：相対参照の移動影響を、Writerより前に独立観測する最小実験

**2026-11-08／SHO #4・#2・#20／実験コード・Owner未受理**

## 1. なぜ必要か

SHO [#4](https://github.com/hat47x/sho-composer/issues/4#issuecomment-6719336224)では、G2-W2の実装と受入を次の三つの**異なるユーザー操作**へ分けた。

1. **W2-N：Save As** — 新たなDocument pathへ意図的に保存する。新ファイルの作成は副作用であり、同内容でもNo-opではない。
2. **W2-E0：既存文書のNo-op Save** — 条件が合致したとき、実際の物理書込み回数を0にする。
3. **W2-E1：既存文書の変更Save** — Editorのdirty epoch・正確なbyte span・実Revision/Grantを照合し、実Storageの条件付き更新・再Openを必要とする。fence/CAS不能なら元文書を無断上書きしない。

すでに[Draft #25](https://github.com/hat47x/sho-composer/pull/25)のG2-W1は別Working Copyを排他的に書き、閉じて再Openできる（Ubuntu20 PASS、Windows19 PASS/1 POSIX SKIP、実証対象は固定HEADに限定）。しかしW2-Nの**Save Asしたときに何が参照先として変化するか**は、bytes一致やG1bのhref集合だけでは観測できない。

原文 `docs/a/report.md` 内の `[図](./img/x.png)` をそのまま `drafts/b/report.md` へSave Asすると、表記もSHAも変わらないが、名目上の相対参照対象は `docs/a/img/x.png` から `drafts/b/img/x.png` へ変化する。文書の保存完了、参照資格、旧Reviewの引継ぎ、実公開の資格はそれぞれ別。

## 2. 実装した最小のread-only観測

`experiments/g2_saveas_preflight/relocation.cjs` は**Parser既存G1bを再利用するテスト専用の純粋なpreflight**である。

- 入力は、**呼出元が既に保持する**Markdown `Buffer` と、明示された二つの**名目的なworkspace-relative POSIX path**。Workspaceの実root、Symlink、ACL、Storage IDや実Sourceのcurrent versionは検証しない。
- G1bの実`markdown-it 14.3.3` CommonMark `link_open` 出現だけを処理する。原MarkdownのRaw SHA、byte数、Parser profile、Source `revision=unknown` を結果へ含める。G1bのblock lineを精密inline byte spanとしない。
- Markdownリンクの単純相対hrefに対して、旧・新Directoryからの**名目的なpath**を比較する。変更あり `requires-review`、同名目target `same-nominal-target`、参照外 `unknown`、外部scheme `unassessed`。あらゆる相対Fileの実存在・実同一性を確認したとは主張しない。
- ローカル文書の`#fragment`は、新しい文書に属する可能性があるため`requires-review`。HTTP等は外部取得しない。Query/fragment付きhref、URIのpercent encoding、絶対参照、root外候補は無理に解決せず`unknown`。
- **一つのリンク出現を一つの行として保持**し、同URLの別Occurrenceを統合しない。Raw HTML anchor、裸URL、画像token、Obsidian wikilink、MMI `![[...]]`、OKF/TEI独自記法はこのGrammarの範囲外。範囲外=文書に参照が無い、ではない。
- 実SourceをOpenすること、Writerを起動すること、OS pathの許可判定、Path移動・Copy、Link先の実読取、Network、Review・TEI Meaning・外部Recipient資格への昇格は**すべて行わない**。

この実装は新しいMarkdown Parser、総合Source Resolver、Storageレイヤ、意味正本を作らない。将来、別構文へ対応する場合は既存MMI/TEI/Editorが担当する実解析範囲をSourceとともに照合する。URLやパスを実解決したと推測してはいけない。

## 3. 独立Expected（SAS-01〜11、実CI結果は別欄）

| ID | 合成反例 | 独立Expected |
| --- | --- | --- |
| SAS-01 | 同一rawを`docs/a`から`drafts/b`へSave As | 対象2リンクは名目参照先が異なる。`sourceSha256`一致でも`requires-review` |
| SAS-02 | 同じDirectoryの別名文書へSave As | 相対Linkの名目Pathが同じでも、Document Identity／Reviewを自動移管しない |
| SAS-03 | HTTP等の外部href | `unassessed`であり実取得・開示・公開Grantは付与しない |
| SAS-04 | `#part`等のDocument内Anchor | 新文書内のFragmentとして再確認、旧Source箇所へ自動リンクしない |
| SAS-05 | HTML Anchorや`![[...]]`の同居 | G1b Link Grammar外、全リンクチェック済みと表示しない |
| SAS-06 | 同じhrefを2回記載 | 2 Occurrencesであり、各々のreview対象を保持 |
| SAS-07 | 相対参照が名目Root外 | `unknown`、許可済み/解決済みへ昇格しない |
| SAS-08 | percent/query/絶対URL形式の複合参照 | 簡易path操作で解析成功とせず`unknown` |
| SAS-09 | 不正Document Path・同一Save As名 | 明示的に拒否、既存Saveに読み替えない |
| SAS-10 | Scoped Linkが0 | Parser Scope内で正常0、文書の全参照が0とは言わない |
| SAS-11 | SHAとParser profileを確認 | 実Parser・Raw SHA・限定Coverage・実Writer不在を確認 |

Expectedはコード出力から生成せず、既存G1bのfixture検証と独立した手書きのpath関係を使用。OS/URL/Workspaceの実Resolver結果をtest-only期待に持ち込まない。

## 4. 製品受入へ渡す、より強い条件

| Gate | 今回観測できること | 必須の次の観測 |
| --- | --- | --- |
| W2-N1（本実験） | 実Parser Scope内での相対href名目影響 | **実Editorから渡された**source/dirty buffer/宛先と、実Host許可root/realpath、Link Target受入Profile |
| W2-N2（正式Save As） | 未実施 | 実許可済み新規Fileの排他作成→Close/別Open Readback、宛先のParent/symlink race、W1のSource/Output FD差、使用者による新Document採用、相対参照の再Review |
| W2-E0（No-op） | 未実施 | 同じDocumentのdirty/disk/revision適合、物理write **0**。新規Save AsのFile CreateをNo-opとしない |
| W2-E1（既存変更Save） | 未実施 | Writer/Editorの選択・明示Diff承認・更新前revision・Storage条件付きcommit・再Open、CASなしは無言Overwrite 0 |
| G3/F0（他Editor/Vault） | 未実施 | 元Source→Save As→相対画像/リンク先の実Provider Read、外部Editor競合、A→B→A、部分File、別Readerの独立受領 |
| H1/K1R/K2/G4 | 独立トラック | SUI Producer→同一実File非Skip、OKF F0、同一選択Provider二Consumer、SHO/Studio実Source受領。W2-N1で代用しない |

Save As先のDirectoryが異なることだけで、リンクを黙って書き換えたり参照元の生Fileを自動Copyしたりしない。参照移動が必要なら**変更提案→根拠と差分表示→明示適用**の別操作にする。編集者の選択Rootに対する既存Hostの権限判断を利用し、新しい中央Hostや万能Path Mapperを導入しない。

## 5. CIと配布

`.github/workflows/sho-g2-saveas-relocation.yml`はNode22・固定`markdown-it@14.3.3`でUbuntu/Windowsに対して本テストを実行する。GitHub ActionsのJob成功・SKIPは**固定tested SHA**へ結び付け、別SHAへ無条件転用しない。

この実験と文書は**SHO mainのReader/Planner/Writerを変更しない別Draft PR**に置く。正式G2-W2 Writer、G3 CAS/fence、実VSCode、SUI/OKF/TEI/外部AI、Owner受理はNOT RUN。原文の通常Markdown編集は外部Providerがなくても成立する設計を維持する。
