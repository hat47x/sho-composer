# SHO E0-MAP：Editor選択位置→原文UTF-8 byte範囲の安全な橋渡し

**2026-11-08 / Draft・Owner未受理／試験用関数。** [SHO #2](https://github.com/hat47x/sho-composer/issues/2)のED-BRIDGE/E0-MAP/E0-V、[#4](https://github.com/hat47x/sho-composer/issues/4)のWriter G2-W2、[#3](https://github.com/hat47x/sho-composer/issues/3)のCLI/Effect、[#19](https://github.com/hat47x/sho-composer/issues/19)の共通文書Consumer、[#18](https://github.com/hat47x/sho-composer/issues/18)/[#20](https://github.com/hat47x/sho-composer/issues/20)のOKF/Vault受領を重複実装せず、**未実証だった選択位置の変換のみ**を実行可能な独立負例へ移す。新しいHost/Registry/Meaning/Document正本や公開API契約を制定しない。

## 0. 現行の実装事実と残された空白

- **SHO main**：G1b Reader／CLI、FIFO対策、G2-Pの純粋byte Patch Planner、Skill草案とSUI合成Raw Readerが存在（PR #21〜24統合済）。G1bの`blockStartLine`や`ordinal`は**編集可能な精密inline byte spanではない**。
- [**SHO Draft #25**](https://github.com/hat47x/sho-composer/pull/25)：G2-W1 test-only Working Copyへの実write、別Open/readback、Src/Outputの同bytes別File・A→B→Aの限定反例をUbuntu/Windowsで確認済。**元文書の正式Save・Editor選択・Granted Root・Storage CAS/fenceではない**。
- [**SHO Draft #27**](https://github.com/hat47x/sho-composer/pull/27)：公開TEIの固定Markdown 4実Fileをprivate SHOの実G1b CLIで読取・SHA/Linkを確認。**OKF F0、K2共通Provider/二Consumer、Reader→Writer編集資格ではない**。
- [**SHO Draft #26**](https://github.com/hat47x/sho-composer/pull/26)：Skill/READMEの証拠範囲を更新中。外部Harness Skill Load/実Saveは別。
- [**TEI共通API ADR-0048**](https://github.com/hat47x/tei-platform/pull/3439)：同一Application Operationを複数Adapterで使う原則。Editorの実状態取得はHost/製品Adapterの責務で、**純粋なMapperがEditor/Source真偽や認可を受理してよい理由にはならない**。

## 1. G2-W2を三つのユーザー操作で分割してからE0を適用する

| 適用先 | 何を証明すべきか | E0-MAPの役割 |
| --- | --- | --- |
| **W2-N 新規Save As** | Editorが選んだ現在のDocument/バッファ、許可Root/出力先、排他的新規File生成・再Open、後続受理 | **既存SourceへByte Patchする前提とは限らない**。新規保存はWriter/Grant側の別手続 |
| **W2-E0 既存No-op Save** | 実保存対象/Version適格、変更なしなら**物理write 0**、dirty bufferとdiskの一致 | 対象byte範囲の変更有無を候補で確認するだけ。W1の`wx` Copyは同内容でも新Fileを作るので代用不可 |
| **W2-E1 既存変更Save** | **実Editor選択→byte span→候補差分→著者の承認→実Authoring Sourceに条件付保存→閉じて再Open→独立期待の照合** | **E0-MAP**が実行可能な最初の1段。Source Revision/Grant/fenceを得られなければ保存へ進めない |

この区分は [SHO #4](https://github.com/hat47x/sho-composer/issues/4)のW2-N/E0/E1に従う。新しい二重WriterやDocument Storeを定義しない。

## 2. 今回のE0-MAP：厳格な単一スナップショット写像

`experiments/e0_editor_map/map.cjs` と17件の`map.test.cjs`を、**test-onlyの純粋関数**として追加。

入力：
1. **実Raw Source bytes**（2MiB上限）と独立に確認したbase SHA-256。
2. **Editorが保持する全文の論理テキスト** `editorText`。ただし**実Source byte列と実際に厳密対応すること**を前提として都度検証。dirty buffer・EOL変換・Unicode正規化に差があれば変換を拒否（黙ってdisk向けbyte spanを作らない）。
3. **同じ論理テキスト内のUTF-16 `{line,character}`開始/終端**と、独立に得た対象選択文字列 `expectedSelectedText`。
4. **明示的BOM表示契約** `preserve` または `strip-one`。前者は原文先頭BOMをEditor中の1文字として表現し、後者は原文BOM 3 bytesをEditorが見せない契約。勝手に推定しない。

検査：
- 元Source SHA/長さ/strict UTF-8と原bytesの再符号化一致、Editor全文のbyte一致（上記明示BOM profileの範囲のみ）を先に要求。
- `{line,character}` が実行内の各行のUTF-16長内にあることを確認。**VS Code `offsetAt`が不正な行/文字位置を補正し得る点を黙認せず、範囲外/サロゲート対内部を拒否**。CRLFの2文字の間の選択位置を推測しない。
- `selectedText`が期待と完全一致することを検査し、**raw UTF-8 byte [start,end)** と独立に再照合。同じURL/文字列が複数回あっても、出現順や文面から対象を推定せず、明示選択位置を使う。
- 戻すのは`startByte,endByte,expectedBytes,sourceSha256,bomView`と`effect=none-mapping-only`,`sourceRevision=unknown`。**File操作・Edit/Save・権限/Provider判断はなし**。既存G2-PにInputするための限定候補に過ぎない。

意図的に非対応：`Editor.isDirty`時の論理テキストと保存済disk bytesの差、Editorの暗黙EOL正規化、非UTF-8原文、未申告のBOM挙動、実VS Code Host `positionAt/offsetAt` 呼出し、Editor/Document Versionの真正性、実Source URI/許可Root、永続Occurrence ID、File System A→B→A。前段の実EditorAdapterがこれらを正しく観測しない場合は**E0-Vで拒否**する。

## 3. 合否をひとまとまりにせず独立Expectedで固定

| 試験 | 入力のポイント | 独立に確認する結果 |
| --- | --- | --- |
| E01 | 🐻のUTF-16長2／UTF-8長4と日本語 | 正確なstartByte/endByte。JS UTF-16 offsetをbyte offsetとして渡さない |
| E02〜03 | BOMをEditorが表示する／除外する明示profile | 異なるEditor表示でも**同じRaw byte fragment**を選ぶ |
| E04 | CRLF＋裸CR＋LFの複数行範囲 | 行・文字からraw [start,end) を計算し、元混在改行を保持 |
| E05 | 同じMarkdown Linkが2回 | 第二の明示選択範囲だけG2-Pで変更、元Source不変。G1bはread-only投影 |
| E06〜09 | 旧Source SHA、EOL正規化、NFC/NFD、dirty buffer | Raw編集位置の推測を拒否 |
| E10〜13 | サロゲート対分割、VS Code補正につながる範囲外、BOM契約不一致、選択old fragment相違 | **誤った範囲へのSilent Applyは拒否** |
| E14〜15 | invalid UTF-8、逆選択、上限超 | typed error。Effectなし |
| E16〜17 | 候補No-op/同一内容別Origin | G2-Pも`changed=false`、File書込0（純粋関数なので当然）。**製品Saveの実write0とOrigin同一性は未証明** |

**独立性の限界**：これはNodeによるローカル計算のテスト。実VS Code TextDocument APIが発した`document.version`/URI/選択、HostとDiskの実byte対応、ユーザーが見たPreview/Diff、実エディタでの再Openは**NOT RUN**。UIのline/characterをテスト入力へ手動指定したことをEditorの実操作証拠に昇格しない。

## 4. 次に連結する実Product E0-V→G2-W2

1. **SHO #2**：VS Code `document.uri/version/isDirty/getText`、`selection`、両端の`offsetAt`/ `positionAt`往復を**同じ同期観測**で取得。補正された不正Position/途中サロゲート、文字/行末を拒否。dirty buffer時は**disk向け写像禁止**（Buffer内diff案のみ）。`document.version`再取得で変化したら旧承認破棄。
2. **SHO #4/#3**：実Source URIとHost許可Root、実File raw bytes、真正のSource Revision/Grant/選択範囲、候補版→著者の明示Diff承認→既存Writerへの条件付き保存→物理write/別Open/raw再読取を**各実Effectを分けて観測**。同じbytes/FDが戻ったというだけでA→B→A防止を主張しない。必要なversion/fenceがなければ元Sourceを勝手に上書きしない。
3. **SHO #19、TEI、SUI、OKF**：G2-W2が完成しても、三視点Data/Function/Business図とCRUDのTEI意味、SUI Item/Canvas Occurrence、TEI Studio二Consumer、OKF Concept/Bundle Required完全性、SUI実Producer H1、AI外部実送出はそれぞれ**別の実Consumer受入**とする。Canvasや文書の表示位置をMeaning・Document Identityへ昇格させない。
4. **Benchmark/Skill**：通常Markdownにも同じSource/Tool/入力・編集Intentを提供。成功例だけでSkillの有益性、編集の質、保存・競合/復旧コストを確定しない。[Draft #26](https://github.com/hat47x/sho-composer/pull/26)のSkill/READMEへ必要に応じて1行参照するが、本PRがScript/Skillの配布正本を増やさない。

## 5. 前提となる権限と資格

Editor Snapshot、Raw Source、Source Revision、Parser/Plugin、Workspace/Root Grant、実FD/保存Receipt、Authoring Review、TEI Meaning Review、公開Disclosureは**別個の証拠**。この試験では最初の二つを指定されたInputでbyte同値確認するのみ。選択Providerの宣言/ロード/実Invoke/ResultやWorld Fingerprintは未実施。新しい共通Host／Registry、万能Lossless AST、第二のDoc/Meaning正本、中央必須KON Dataspaceを前提にしない。SHO単体の通常Markdown編集を外部PluginやOKFのオンライン化待ちにしない。

**実行証拠の状態**：本資料作成時点では当該HEADに対するUbuntu/Windows新CIを未確認。テスト追加は正式製品受入に昇格しない。成功後にRunner ID・正確なtested Git SHA・OS別のPASS/SKIPをこの文書またはPRに追記する。

## 2026-11-08 E0-MAPの実CI記録（固定HEADの限定資格）

**tested Commit：`3f44014b31cfcec3e167e03511c9bbbde45b3aff`**。[GitHub Actions #42486600948](https://github.com/hat47x/sho-composer/actions/runs/42486600948)のE0-MAPジョブは**Ubuntu/Windowsともcompleted/success**。両OSの実Jobログを確認した。

| Suite | Ubuntu | Windows | 範囲 |
| --- | --- | --- | --- |
| 現行G1b Reader回帰 | 22 tests / **21 pass / 1 skip / 0 fail** | 22 tests / **20 pass / 2 skip / 0 fail** | 既存G1b製品Reader、OS専用Skipを維持 |
| G2-P Planner回帰 | **14/14 pass** | **14/14 pass** | 既存test-only raw bytes候補計算 |
| **E0-MAP新規** | **17/17 pass** | **17/17 pass** | 試験入力された厳密Editor全文・UTF-16選択からraw byte spanを算出 |
 
E01（日本語・絵文字byte差）、E04（混在EOLの複数行）、E05（同じURLの第二出現だけG2-Pで変更）、E17（同byte別OriginでもMapperはOriginを持たない）を実ログで個別確認。**VS Code拡張・Editor Source真正性・G2-W2製品Save・Root/Grant・Storage fence・Owner ReviewはNOT RUN**。成功したのは純粋な写像・一部G2-P連結だけ。

**同時進行の別契約**：[SHO Draft #28](https://github.com/hat47x/sho-composer/pull/28)は**Save Asした場所の相対リンク解決先が変わる**ことを、11件のtest-only preflightで分離（[CI #42486354745](https://github.com/hat47x/sho-composer/actions/runs/42486354745)はUbuntu/Windows成功）。E0-MAPはEditor選択のbyte対応、#28は新保存先に相対的なリンクの解決先差。**G2-W2-Nは#28のリンクPreflightとHostの明示承認、G2-W2-E1は本E0-MAPと実Editor E0-V・正式Writer、G2-W2-E0は無変更Save実write0**をそれぞれ検証する。互いに代用したり、3 PRを1つの製品縦断PASSに集約しない。

**重要な資格上限**：`editorText`はテストが指定した文字列であり、実VS Codeが同じ値を返した証拠ではない。値が異なる場合は例外で止める（安全なDisk Patch範囲なし）が、実EditorのBuffer/Source Revisionを発行する資格はまだない。BOMの`strip-one`は明示された表示モデルのみであり、あらゆるHostのBOM取扱いに適合するとは言えない。UnknownなEOL/Encoding変換を発見することが次のE0-V実証。
