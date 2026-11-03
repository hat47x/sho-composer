# M0-EX Markdown Source Fidelity：元表記の保持と実保存資格の境界

**2026-11-03／Owner受入前・Draft。** SHO Research IndexのAuthoring Sourceを正本とする設計を、TEIの[統合済みSource Fidelity設計 PR #2674](https://github.com/hat47x/tei-platform/pull/2674)（SF-L1〜L6、SF-01〜18）と照合し、[SHO #4](https://github.com/hat47x/sho-composer/issues/4)／[SHO #7](https://github.com/hat47x/sho-composer/issues/7)のM0-EXへ具体化する。TEIの設計参照であって、TEI Studio Writerの完成やSHOでの正式採用を意味しない。

## 判断を一つ進める：AST上で同じ資料一覧 ≠ Authoring Sourceの同じbyte

文献索引はLink・Heading・ListItemの**読み取り専用Projection**。構造が同じでも、著者が使ったBOM、改行（CRLF/LF混在）、脚注・コメント、同じURLの別Occurrence、末尾改行、空白、コードフェンス種別は**元Markdownの保存正本として尊重**する。

- CRLFとLFの2文書は**同じLink occurrence Projectionを生成可能**だが、元bytes／Source Revisionは異なる。
- 1行だけの説明編集なら、変更を意図した原文fragment以外のbytesを保つ。Markdown ASTの全文再直列化、展開JSONへの保存、暗黙の整形は行わない。
- HTMLコメント／Graphviz・式・DSLフェンス中の文字列を解析できなくても、**不明なAuthoring Sourceはopaqueのまま保持**する。リンク索引として未対象のものをSourceから削除しない。構文リンク、実Renderer、実外部取得と意味Roleは引き続き別。
- Markdown-it系のblock line mapは**Linkの精密なUTF-8 byte-spanを保証しない**。日本語・絵文字・UTF-16 editor位置と実byte offsetを混同しない。現在の小Spikeは**選択1行のexpected textとSource全体hashを照合する編集**であり、任意のMarkdown構造編集API・永続Occurrence IDではない。
- **No-op Save≠Explicit Copy**。製品の通常Saveで変更がない場合は書込みゼロが受入候補（TEI SF-L1）。一方、本Python spikeのrevise-lineは**別作業ファイルを作る明示的Copy操作**なので、replacementが元と同じでも新ファイルを生成する。これを「no-op Saveの実装成功」へ転用しない。

## 実行可能な小反例（Draft #13のテストを追補）

[SHO Draft PR #13](https://github.com/hat47x/sho-composer/pull/13)のexperiments/m0_ex/test_cli.pyに次の3ケースを追加。

| ID | 試験 | 局所観測と限界 |
| --- | --- | --- |
| M0-SF1 | BOM＋CRLF/LF混在＋HTMLコメント＋tilde Graphviz fence＋tab付き説明＋別Occurrence＋EOF改行なし。3行目のメモだけ編集 | 明示的作業コピーが**old fragmentだけを1回置換した独立expected byte列**に一致。元Source／Opaque構文／前後の改行／BOM／別Occurrenceは不変。これは**一行パッチの限定観測** |
| M0-SF2 | CRLF版とLF版から同じread-only Indexを取得 | Link occurrencesは等価、Source digestは異なる。構文同値をそのまま保存byte同値とは扱えない |
| M0-SF3 | replacement-line＝expected-lineで実験revise-line実行 | 変わらないbytesの**新しい別作業ファイルは生成される**。製品のNo-op Save（書込みゼロ）のテスト・完成ではない |

**局所実行**：Python 3.13.5、markdown-it-py 4.2.0で、新規3件に相当する独立ローカル試験を実行し**3/3 PASS**（0.007秒）。実験CLIをGitHub格納bytesと一致するよう再構成し、Git blob SHA 64c33b852b3afc41fda9c4a29fb3368eaea74c4e の一致を git hash-object で検証してから試験。GitHubブランチへ追記したテスト全20件を**一括で実行したわけではない**。先行17/17は[前回の別証拠](./VERIFICATION_2026-11-03.md)。したがってこの資料は「現行HEADの20/20 PASS」「GitHub CI PASS」を**主張しない**。

## M0の追加受入票（未検証項目を残す）

| ID | 判定対象 | 現状態 |
| --- | --- | --- |
| M0-SF1〜3 | 上記のPython実験の局所境界 | 局所3/3再現。SHO製品未実行 |
| M0-SF4 | **実SHO Save(no-change)は物理書込みゼロ**、元byte・可能な範囲でmtime不変 | NOT RUN |
| M0-SF5 | 実Editor/CLIから同じSource Occurrenceを一意に選択して最小byte-span Patch、別Occurrenceは非変更 | NOT RUN。inline byte-span/永続ID未実装 |
| M0-SF6 | 構文解析→保存→閉じる→再開で、BOM/CRLF/LF混在/コメント/EOF/表・Fenceを原byte保持 | NOT RUN。実SHO Save/Reopen未実装 |
| M0-SF7 | Formatterによる暗黙の全体再整形をSaveから分離。明示FormatはPreview・差分範囲承認 | NOT RUN |
| M0-SF8 | Parser/Role不明や非可逆な構造編集で、Opaqueを保持し書戻しを拒否またはRaw編集へ | NOT RUN |
| M0-SF9 | 編集後の再解析で、Linkの実効URL・親子・引用Claimや別Sourceへの影響を確認 | Python小反例のみ。製品E2E NOT RUN |
| M0-SF10 | 他Writer、A→B→A、出力部分書込、Browser/Preview等、Source/Effect現在性を別々に監査 | 既存Python負例のみ。Storage fence・OS-level・GUI NOT RUN |

## 実装・Ownerの最短経路

1. **SHO #7/#3 M0-A**：実利用Node／MMI互換Markdown ParserでRI-L0-01/02と本追加例の元bytesを読取。実消費Source Digest・Parser版/profile・Link範囲・行mapの限界を付記する。Python実験から実製品へ自動昇格しない。
2. **SHO #4/#2 M0-B**：実Editor/Writerのno-op Save、最小Patch、保存再開、dirty bufferとdiskの区別を試験。書込みの有無とbyte差分はスクリーンショットではなく、独立Source再読取・適切なI/O観測で判断。
3. **SHO #3/#4 M0-N**：元Source version/fence、競合・ABA、部分artifactのrecover/inspect/discard。digest再読取は歴史的無変更を証明しない。元Sourceを勝手に上書きせず、曖昧な結果を受理・外部送出しない。
4. **SHO #8/#9**：Task-relative Slice／論文→設計・コードへの根拠束縛と、通常テキストとの情報等価・総作業費比較。Plain側にも同じ著者記述・表示情報を与え、構造索引が原因で表記・注記を落とす欠点は失点として扱う。

新しいMarkdown専用Host、第二Document/Meaning SSOT、万能Lossless AST/GraphDB、永続Registry、固定Public Schemaはこの試験で要求しない。TEI Meaning受理・SHO Document Review・MMI Source解決・外部AI実送信とTargetの実行資格は引き続き異なる責務である。
