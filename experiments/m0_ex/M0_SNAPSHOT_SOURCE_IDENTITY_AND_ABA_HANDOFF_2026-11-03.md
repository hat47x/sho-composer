# M0-EX：入力版・Source identity・ABA・出力部分作用のConsumer受入境界

**2026-11-03／試験計画（Draft）**。SHO製品の正式schema、公開CLI契約、OS/Hostの原子的保存、TEI意味受理、Owner受理ではない。依存：[Draft #12](https://github.com/hat47x/sho-composer/pull/12)のRI-L0-01固定原文/期待と[本Draft #13](https://github.com/hat47x/sho-composer/pull/13)のPython test-only CLI。

## 見落とされやすい二つの差

### A. Same content ≠ same source identity

異なるパス（left.md / right.md）へ同一Markdown bytesを書き、現行inspect(raw)を両方に適用すると、同じsourceSha256／同じLink occurrencesを返す。**構文Projectionが内容等価であること**は確認できても、**同一Document・同じ掲載Occurrence・同じ元Source・同じ権限・同じReview**だという証拠にはならない。Source relocationはTEI既存のWorld/SourceIndexの区分と類似するが、SHOの正式モデルにTEIの型を転用しない。

### B. A→B→A (ABA) ≠ no intervening change

実験のrevise_to_new_fileは生成の前と後でSource bytesを再読取するが、二度の読取間で同じPathのbytesが A→B→A と変わると、確認時にはSHA-256(A)へ戻り、sourceLeftUnchanged=true／成功になり得る。ローカルの注入試験で、実際にBが存在したのちAへ戻り、成功扱いとなることを**意図的な既知の限界として**再現した。

これはSHA-256の衝突ではなく、**観測していない中間版**に由来する。source digest、mtime、FileStatや二度の読取だけでは「途中に変更がなかった」という歴史的事実を一般には証明できない。

## 作業記録の最小観測項目（候補・正式schemaではない）

| 関心 | 残す／Consumerが確認するもの | それだけでは示さないもの |
| --- | --- | --- |
| 入力の特定 | 文書/Occurrence参照、依頼されたsource path、実読取Sourceの所在（許可範囲）、Source bytes digest、読み取った版 | 同bytes別所在の意図したSource一致 |
| 読取スナップショット | 実消費raw bytes、Parser name/version/preset/grammar scope、結果の内容版 | 他Consumerのdirty buffer/保存済みdisk/Previewで使った版 |
| 改版の資格 | Storage providerが供給する条件付きrevision / compare-and-swap / fenceの有無、実観測 | digest同値だけによる履歴不変、ABA不存在 |
| Document editing | 一つのLink occurrenceへの操作意図、指定文書版、行・原文条件、結果の別作業ファイルbytes | 永続Occurrence ID・自動MOVE/COPY同定・Owner review |
| Output effect | 出力path、open/write/flush/reopen/recheckの実際の到達段階、partial/unknown、再照合要求 | 成功exitだけで原子性・耐障害性・現在適用性 |
| Disclosure | index-only/projectionと実取得Source・外部AI送出・プレビュー受動通信の別記録 | 構文解析無通信からGUI全体のネットワーク0 |

Pathやfilesystem identityの利用は環境依存であり、外部AIへローカル機密の実パスを無条件に送出しない。物理inode等も、元Sourceの業務上の同一性の代替ではない。正本文書・TEI Meaning・MMI Sourceを横断する新中央Registryは設けない。

## M0 consumer段階に引き渡す反例（本体未実行）

| ID | 条件 | 合否判定の対象 |
| --- | --- | --- |
| M0-ID1 | 同一bytesの文書A/Bが別パス・別Occurrenceに存在 | 構文値の再利用は可能候補だが、適用先Source/Review/公開資格は分離 |
| M0-ABA1 | 取得元の保存版がA→B→Aに戻る | 2度のdigest一致を「変更履歴なし」と宣言しない。Storage version/fenceが無ければ不明 |
| M0-IO1 | 出力を開いて13bytes書いた後のI/O failure | 部分artifactと要照合を報告。無条件の再試行／採用なし |
| M0-IO2 | 作業出力を再読取した後、Source最終読取が失敗 | ファイル生成事実と現在Sourceの資格不明を分離 |
| M0-C1 | dirty editor bufferと保存diskの内容が違う | 実際にどのbytesを解析・引用・送出したかを明記 |
| M0-C2 | 後着した旧解析結果が、新しいSource/Parser profileへ適用される | 旧結果は履歴として保持可能だが現在結果へ自動上書きしない |
| M0-R1 | 旧Reviewを撤回後に旧bytesへ戻す | byte一致だけでReviewを自動復活させない |
| M0-REC1 | 再起動時に部分ファイル／採用前Working copyが残る | detect → inspect → reconcile/discardの明示操作、既存採用Revisionを維持 |

**局所実測**：現在のPython test-only suite 17/17 PASS（2026-11-03 JST、Python 3.13.5／markdown-it-py 4.2.0）。新たな2試験はtest_same_content_from_distinct_paths_is_not_same_source_identity、test_aba_rewrite_between_checks_is_not_detectable_by_digest_alone。変更後のtest_cli.py Git blob SHAは 3f88881c0cb7f192253467f46e28b2e96e228304 でローカル実行byteと一致。**このPASSはA/Bの誤った昇格を防ぐための反例の再現であり、ABA対策の実装成功ではない**。

## 次の実装順序と判断点

1. **M0-A**：SHOを利用する対象のNode/既存MMI系Parserで固定Markdownを実読取し、文法scope・本当に消費したSource版・Link/見出し/親子構造・coverageを比較。Pythonの試験結果で代替しない。
2. **M0-B**：SHO実Editor/CLIでOccurrence局所編集・Save/Reopen・旧版拒否。Fileの部分生成時には状態を嘘なく返し、Sourceが本当に固定される方式は利用するStorage/FSの契約を照合して選ぶ。
3. **M0-N**：同時書込、ABA、後着旧応答、crash/permission、fsync/atomic publication、再起動Recoveryの実Targetテスト。システムレベルの保護がないなら indeterminate にとどめる。
4. **M1+**：#8 Research Slice（目的相対selection）→原典実取得→出典付きClaim→Design Proposal→TEI/外部Code→独立Oracle。#9ではPlain側へ同じ事実と実験条件を供給し、成功・失敗・手戻り/Token費用まで比較する。

**判定原則**：作業文書を保存できること、正しい文法を解析できること、実Sourceが同一か、改版履歴が不変か、残存Outputが採用可能か、AIへ送ってよいか、TEI Meaningが受理済みか、論文が実装で再現されたかは**独立した資格**。SHO製品・OS-level・AI/Target E2E・CIはNOT RUN。Draft #13は#12にstackしたままOwner判断待ち。
