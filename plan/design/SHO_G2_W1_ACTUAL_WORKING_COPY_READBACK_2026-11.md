# SHO G2-W1：新規Working Copyへの実書込・別Open再読取の最小受入

**2026-11-08 / Draft、Owner未受理。** 現行mainへ統合済みの G1b Reader（SHO PR #17の旧UI状態と切り離す）、FIFO対策 [#22](https://github.com/hat47x/sho-composer/pull/22)、SUI合成Reader試験 [#21](https://github.com/hat47x/sho-composer/pull/21)、G2-P純粋byte Patch [#24](https://github.com/hat47x/sho-composer/pull/24)を直接基点とする。次の**本番G2 Writerを作る前に**、実ファイル効果を小さく観測する試験。新Host・Storage/Source Registry・永続Occurrence ID・正式Writer APIを作らない。

## 事実の更新

2026-11-08のGitHub PR APIで、SHO #21, #22, #23, #24 は **merged=true / closed** を確認。前段の「未マージ」は過去の状態であり、ここでは現在のmainにあるReader/FIFO/Skill/Plannerを利用する。G2-P PR #24固定[Actions #42397128510](https://github.com/hat47x/sho-composer/actions/runs/42397128510)はUbuntu/Windowsとも completed/success。**mainへの統合と、実SHO Saveの完成は別**。

## 今回の実行単位はG2-W1（明示Working Copy）

`experiments/g2_working_copy/writer.cjs` はテスト専用。実利用のEditor Saveではない。

1. 元Markdownを**regular fileとしてFDで開き、2MiB+1 byteの有界read**でSource raw bytesを取得。POSIXではNONBLOCKにしてFIFOで無期限Openしない。実受領したbytesをG2-Pの`baseSha256`と比較し、old fragment/明示UTF-8 byte-span/UTF-8境界を検証。
2. 読込元を上書きせず、**別名の新規ファイル**を`open('wx')`により排他的に作成（既存出力は拒否）。指定位置の変更をG2-Pでメモリ上の候補へ適用する。**既存の実保存Writerを置換しない**。
3. 出力へbyte列を書込み、閉じて別FDで**実ディスクを再Openして読取り**、全byteが独立期待と一致するか照合。元Sourceも再読取し、SHA不一致なら作業コピーが残っていても現在採用不可（要照合）。
4. 一部書き込んだ後や、出力を閉じた後の読取失敗、元Source最終確認失敗などは、**失敗=無作用**とみなさず`needs-reconciliation`と出力状態／stageを返す。部分ファイルを勝手に消去・再試行・正式版へ改名しない。
5. `baseSHA`と元SourceがA→B→Aになる途中変更、Sourcepath/親directoryのsymlink race、OS全副作用、`fsync`・原子的rename/ durable receiptは**保証しない**。出力ディレクトリやファイル名の認可もこの試験では行わない。

返すstatusは、候補実再読取一致の`working-copy-readback-verified`、既存出力拒否の`rejected`、出力作成・部分作用/確認不明の`needs-reconciliation`・`indeterminate`を区別する。全statusに`sourceRevision=unknown`を保持する。元Documentの正本Revisionとみなしてはならない。

### 実行可能な独立Expected

| テストID | 実験 | 独立に観測すべき結果 |
| --- | --- | --- |
| W01 | **実G1b子CLI**で固定Markdownをread→指定byte-spanでG2-P→出力へ書込→再読取→G1b子CLIで結果をread | 原文不変、対象説明だけ変更、source/candidate SHA、Link出現/階層不変、実disk再Open |
| W02 | 同じfragmentが2回、第二だけ変更 | 原文第1出現不変、第二の出力だけ変更 |
| W03 | 同じold/new＝No-op候補 | 明示Working Copyとして**新ファイルが作られる**。実Editor `Save(no-change)` write0の成功とは異なる |
| W04〜06 | stale base、出力既存、Source pathと出力同一 | 元Source/既存出力を上書きしない |
| W07〜08 | 部分writeでI/O failure、出力close後のreadback失敗 | 実ファイルが残り得ることを確認して要照合、暗黙rollbackなし |
| W09〜10 | 出力後にSource changed、Source final rereadが失敗 | Output effectの成功とSource最新版採用資格を分離 |
| W11〜12 | UTF-8途中断片、2MiB超input | Outputファイルを作る前に拒否 |
| W13 | 出力parent欠落 | Open失敗の作用不明扱い（安全なNo-effect証明を作らない） |
| W14 | POSIXのwriterなしFIFO | 無期限停止せず通常File以外を拒否。Windowsでは専用SKIP |

W01は**実G1bのread-only CLIを前後で2回起動する**限定的な製品入口を含む。ただし編集SpanはReaderによる導出ではなく**テストが元byteから独立に選択**した。二度のReader呼出しは同一Source/実Editor revisionに対する自動的な書戻し資格ではない。

## 次の開発段階（#4と#3、その他はOwner別）

| Gate | 次に必要な事実 | 今回の上限 |
| --- | --- | --- |
| G2-W1（今回） | 実Fileへの**別Working Copy保存→再Open→独立byte期待**、partial effect観測 | どのDocumentを正本として上書きできるか不明。CIは本Spikeだけ |
| **G2-W2** | **実SHO Editor**がSourceの許可root/realpath/revision・精密byte-span/dirty bufferを実解決。User diff previewから明示承認の後、適用・閉じる・再開。no-op Save物理write0 | NOT RUN。今回`wx` Copyのno-op作成を代用しない |
| **G3** | storageが供給するversion fence/CAS、同時writer、A→B→A、クラッシュ後部分File/元版継続、再起動/reconcile/discard | NOT RUN。SHAと再readだけで履歴無変更を宣言しない |
| **H1（SUI→SHO）** | [SUI #3397](https://github.com/hat47x/sui-sensemaking/pull/3397)の**実Producer**が作った1実FileをSHO実G1b Readerが受け取る | [SHO #21](https://github.com/hat47x/sho-composer/pull/21)はmain統合でも通常H1の一通しはSKIP |
| **G4（TEI Studio）** | 同じ実Source bytesをSHOとStudio各Consumerがreadした事実、選択Pluginのactual Invoke、TEI Data/Function/Business三視点Diagram/CRUDの源泉・意味・出力範囲 | NOT RUN。TEI [#3354](https://github.com/hat47x/tei-platform/pull/3354)の限定Context CLIと図面Reader資格を混同しない |
| **K（OKF/Vault）** | 生Markdown正本とOKF派生Bundle、File保存ACKと必要Concept/indexの全Recipient readを独立評価 | [TEI Draft #3329](https://github.com/hat47x/tei-platform/pull/3329)とSHO #18/#20の計画Owner。F0/K2実受渡しNOT RUN |
| **研究Benchmark** | #7 Owner受理済みD02直交軸、Plainと同じ原文/Source/Tool/予算、Source選択と検証母集団の分離、独立Target Oracleと総作業費 | #8/#9/PR #11。SHO Writerの局所成功からAI論文→コード優位は未評価 |

**方式上の結論**：G2-W1では新Reader/Parser/Host/Source Ledger/万能Markdown CSTを追加しない。G1bから得られないbyte-spanやOwner/Authorityを推測せず、G2-W2以降で**既存の文書編集・Provider/Storage契約に接続して**保存資格を証明する。Canvasの表示Occurrence≠Document Source、TEIの意味受理≠SHOのRaw Save、OKF Knowledge Bundle≠Plugin BOM/Execution Receiptを継続的な境界とする。

**CIとOwner判断**：この文書作成時点では、新test-only WriterのCIはまだ別確認対象。GitHub test successが得られても、正式Writer/Public API/保存トランザクションのOwner受入には昇格しない。

## 2026-11-08 実CI追補：W1実File保存/再読取の限定確認

**対象Commit**：`d70912832de3755c7caf618b48a63de1dcfad164`（文書追補前のSHA）。[GitHub Actions #42441495957](https://github.com/hat47x/sho-composer/actions/runs/42441495957) のUbuntu/Windows **両Job completed/success**、実Jobログから次を確認した。

| Suite | Ubuntu | Windows | 注意 |
| --- | --- | --- | --- |
| 現行main由来 G1b Reader | 22 tests / **21 pass / 0 fail / 1 skip** | 22 tests / **20 pass / 0 fail / 2 skip** | OS固有の既存テストSKIPをPASSとしない |
| G2-P Planner | 14 tests / **14 pass / 0 fail** | 14 tests / **14 pass / 0 fail** | Writer動作は含まない |
| 新G2-W1 Writer | 14 tests / **14 pass / 0 fail** | 14 tests / **13 pass / 0 fail / 1 skip** | W14はPOSIX FIFO専用、WindowsはSKIP |

実行ログでW01（**実G1b子CLI→新Working Copy実Write/別Open→実G1b子CLI**）、W07（部分File/I/O失敗の要照合）、W09（元Source後着変更時はOutput作成と資格を分離）、W14（Ubuntu実FIFO無待機拒否）を個別確認。WindowsのW14がSKIPであるため「Windows FIFO対応」を主張しない。

**誤認防止**：これは本PR branchの試験用Writer実装に対する再現性であり、製品EditorのSave/Overwrite、安全なroot権限、実Storage transaction、fsync耐久性、ABA防止を実証したものではない。同一rawを二つのReader呼出しで確認しただけでは、跨プロセスSource版の無変更も証明できない。この追補は新しいGit commitになるため、上記結果の正確な観測対象は明示した旧SHA。Owner受理・main統合はいずれも未実施。

## 2026-11-08 追加実証 W15〜W17：同じbytesでも別File、A→B→A、出力の後着改変

前回のW01〜W14は「指定したSource raw bytesから新しいWorking Copyを作って再読取できる」段階。本追補では**元Source pathを別の実Fileで置換してもbytesが同じ**という検出可能な反例と、**途中変更→復元は検出できない**という反例を同時に固定した。

### 実装の最小差分（test-only）

- `readRegularBounded` のFDに対して `fstat` し、実OpenしたSourceの `dev`／`ino` を**一時的な照合値**として記録する。終了時もSource pathを別FDでOpenして `fstat` し、両方が正のsafe integerとして得られる場合だけ`dev/ino`不一致を検出する。
- **同じSHAでも別File実体なら** `status=needs-reconciliation`、`reason=source-file-identity-changed`、`effect=output-created-readback-verified` を返す。実Working Copyは存在したまま、元Sourceの変更・履歴無変更・採用済みという主張をしない。
- `dev/ino` はファイルシステム・OSに依存し、値が取得不能・再利用・同値なら検出できない。**同一の実体で内容をA→B→Aと戻せばこの方式は依然成功扱い**になる。Receiptの `sourceRevision=unknown` は変えない。これは**Storageの版/fence/CASの代替ではない**。
- 出力をcloseした後、独立の実readback前に別Writerが上書きした場合はbyte不一致で `needs-reconciliation/readback-mismatch`。作業ファイルを削除・自動再実行・元文書へ無断適用しない。

### 固定試験とCIの観測

| ID | 実ディスク／割込み条件 | 独立Expected | 結果 |
| --- | --- | --- | --- |
| **W15** | 最初のSource FDを閉じた後、同じbytesの別のregular fileへpathを差替える（前の実Fileも残す） | `dev/ino`が識別可能なOSで`needs-reconciliation/source-file-identity-changed`、候補Working Copyは残存 | Ubuntu/Windows PASS |
| **W16** | 元Sourceを一度別内容へ書換えてから同じ内容へ戻すA→B→A（同じFile実体） | `working-copy-readback-verified` となってしまうBlind Spotを再現し、`sourceRevision=unknown`と明示。**成功=歴史的無変更ではない** | Ubuntu/Windows PASS |
| **W17** | 出力Fileを閉じた後・readback Open前にbytesを改変する | 出力は残るが`needs-reconciliation/readback-mismatch`、元文書不変 | Ubuntu/Windows PASS |

**実CI証拠**：テスト/コードのhead `4474329b9c513fdd705e38c76b43071c54c413c3` に対する[GitHub Actions #42460700115](https://github.com/hat47x/sho-composer/actions/runs/42460700115)は Ubuntu/Windows共に SUCCESS。実ジョブログ：

- Ubuntu：G1b Reader **21 PASS / 1 SKIP**、G2-P **14/14 PASS**、G2-W1 **17/17 PASS**。FAIL 0。
- Windows：G1b Reader **20 PASS / 2 SKIP**、G2-P **14/14 PASS**、G2-W1 **16 PASS / 1 POSIX FIFO SKIP**。FAIL 0。
- W15/W16/W17は両OSで実行されPASS。W15は当該FileSystemの `dev/ino` が違う場合のみ検出を合格とする。検査可能なFile Identityの範囲が増えた証拠で、ファイルシステムを越えるID正本の導入を意味しない。

### G2-W2/G3の受入へ組み込む成熟差分

| Consumer/操作 | G2-W1で今わかること | 次のRequired（未実施） |
| --- | --- | --- |
| **SHO Editor→Writer** | raw入力・候補・別Working Copy・readbackが一致する場合がある。Blob/同じリンク集合だけでは元文書の同一性も版履歴も保証しない | **実Editorが選択したOrigin/正当Root/dirty buffer/精密span/Grant**を既存Source Writerへ渡す。Document/Occurrence/Versionを明示してプレビュー・明示受理後に実Save/再開。No-op Saveの**物理writeゼロ**を個別試験 |
| **Storage/同時Writer** | 同bytes異Fileの一部をFD identity照合で検出。出力後の改変をrereadで検出可能。A→B→Aは検出不能 | Storageが提供する**実Revision token/lock/fence/CAS**と実commit結果で評価。source path/path component/symlink/Hardlink/ACL race、partial FileのCrash Recoveryと曖昧Resultの再照合を独立試験。Hash再読だけで更新資格としない |
| **TEI Studio・SUI** | File/bytesと表示/意味の同一性は異なる。G2-W1はTEI Provider/SUI Producerを実呼出ししない | TEI StudioとSHOの**同じSourceの実byte消費**、SUI Producer→同一File→SHO ReaderのH1、Data/Function/Business Relation/CRUDとCanvas Occurrenceの別Identity・Source/Meaning受理 |
| **OKF/Vault/AI** | 1つのraw Working Copyの実Readbackは成功する場合がある | OKF派生Bundleの全必要File/Link/Recipient実Read・開示、Vault同期の旧新混在/online-only/ABA、Skill/AI外部Recipientで実出所・許可・Receiptを別に照合 |

**採用判断**：W15の局所identity guardはG2-W1実験の**検出能力の改善**として採用候補に留める。正式なStorage identityやSource RevisionはHost/既存Storageに属する。W16で再現したA→B→Aが残るため、**G2-W1をG2-W2/G3受入済みへ昇格しない**。この資料の追加は新commitを生成するため、上記CIは明示した旧headに紐づく。

## 2026-11-08 追加成熟差分 W18〜W20：出力Pathにも実体差替え・ABA・観測不能がある

W15〜W17は**元Source pathの同bytes別File差替え**と**Outputの異bytes書換え**を観測した。次の見落としは、**OutputがClose後に同bytesの別Fileへ差し替わっても、raw hash/readbackだけなら`working-copy-readback-verified`となる**こと。

### 最小実装差分

- W1 test-only Writerで、`open('wx')`した**出力FDを直接`fstat`**し、生成した作業ファイルの`dev/ino`（観測可能な場合）を保存。書込/Close後に出力pathを**別FDでOpen**した際にも`fstat`し、readback bytes一致に続けてFile Identityを照合する。
- 出力pathの差替えが区別できる場合は`needs-reconciliation / output-file-identity-changed`、`effect=output-created-or-rebound`。**部分/差替えFileを勝手に消さず**、元Sourceへの適用や正式採用を拒む。
- 比較できないFile Systemでは成功時でも`outputIdentityComparison=unknown`。比較できた場合にのみ`same-observed-dev-ino`と記録。どちらも永続的なDocument/Storage Revisionではない。
- Outputそのものが途中でA→B→Aと戻れば、初回FD/再Openの実体とbytesが等しくなり、再読取成功となる。**履歴の無変更は証明できない**。これは元SourceのW16と同じ制約であり、History/CAS/fenceを独自Writerで偽装しない。

### 実行可能な3反例

| ID | 合成実OS入力／間隙 | 独立Expected | 何を証明しないか |
| --- | --- | --- | --- |
| **W18** | 出力Close後、元のOutput Fileを残したまま、同じbytesの別Fileをそのpathへ配置 | 元/別Outputとも同じSHAでも、実体が区別できる場合`needs-reconciliation / output-file-identity-changed` | Cloud Vaultや全FileSystemのCAS/Identity |
| **W19** | 同じOutput Fileに対する A→B→A をreadback前に注入 | byte/FD一致でW1限定成功を返してしまう盲点を明示。永続Source/Output Revisionは不明 | File履歴の無変更・Durable Commit |
| **W20** | 生成FD/再Open FDの`ino`を観測不能として独立注入 | `working-copy-readback-verified`（byteだけ）でも`outputIdentityComparison=unknown`を明示 | 実体同一・Grant・公開/外部Recipient可用性 |

**CI実証**：test/code固定Commit `eb12e0cc2eff01ef0be9270c3a0a6adb77b3a09a`、[GitHub Actions #42461729731](https://github.com/hat47x/sho-composer/actions/runs/42461729731)の**Ubuntu/Windows両Job completed/success**。実ログのW18〜20は両OSでPASS、W1全体は**Ubuntu20/20 PASS・Windows19 PASS/1 POSIX FIFO専用SKIP・FAIL0**。同Jobで既存G1b Reader Ubuntu21 PASS/1 SKIP・Windows20 PASS/2 SKIP、G2-Pは両OS14/14 PASS。

- **実際の失敗と修正も記録**：初回追加Commit `f0104317...`の[CI #42461646863](https://github.com/hat47x/sho-composer/actions/runs/42461646863)では両OSでW20がFAIL。原因は**試験モックで`fs.Stats`をspreadし`isFile()`等のprototype methodを失ったこと**であり、W18/19はPASS。W20の試験モックを`Stats`オブジェクトのまま`ino=0`にする修正後、上記実CIでW20を含む両OS緑を確認。この初回赤を製品Writerの障害検出・対応成功と取り違えない。
- **観測上限**：G2-W1は別作業ファイルの現在bytesと二時点のFD Identityの一致／不一致を限定的に比較するtest-onlyコード。inode再利用/Unknown・path/親component置換・Hardlink・ACL/Root・OS crash・fsync/atomic publish・A→B→Aは無保証。実SHO Editor Save/再開とSource/Output version／Authorityを兼ねるものではない。

### G2-W2／G3へ渡す二系統のFile Identity受入票

| レーン | Required/観測項目 | W1時点の資格 | 次の製品受入 |
| --- | --- | --- | --- |
| **Origin/Source** | Owner Document・許可Root/realpath、Editor dirty vs disk、実Source FD/raw digest/現在Revision・選択Occurrence/byte span | raw bytesと二時点のdev/inoを限定観測。歴史Version/Grantはunknown | 実Editorの選択・権限・base Revisionに結び付け、無音再選択/別File適用を拒否 |
| **Output/Working Copy** | 出力先Grant/Root、実新規作成FD、書込・Close、別Open FD、bytes/digest、rebound/partial effect、後続Reader受領 | 候補bytes＋実File readback。dev/inoが観測可能な場合はPath reboundを一部検出 | 実WriterでOutput資格と公開先/受領を別確認。no-op Save物理Write0、異常時の`needs-reconciliation`、原子公開・耐久性はG3 |
| **History/Publication** | Storage Version/fence、競合検出、A→B→A、atomic visibility/durability/Recovery、外部Recipient実read | **全てunknown / NOT RUN**。SHA/dev/inoでは完成しない | G3実Storageが返す実Version/ReceiptとIndependent Expectedを照合し、Owner/外部開示はさらに別 |
| **Derived Documents/Consumers** | TEI図面/CRUDと元Semantic Rev、SUIのItem/Canvas Occurrence、OKF派生Bundle/根File全件、AI出典・実送出 | W1によっていずれも資格増加なし | 各既存Owner（SHO #19/#20/#18/#21、TEI/SUI/TAI）の実Consumer受領を分ける |

**採用判断**：Writerを新たに一般化するより、最初に**書いた新Fileと、読み直したPathで得たFileが同じとは限らない**ことを可視化し、作成・Readback・最新版採用・公開を別判定する。G2-W2の正式製品設計に`dev/ino`を必須永続IDとして持ち込まない。Version Authorityは既存Host/StorageとOwner判断に属し、新Host・第二Source/Meaning SSOTは設けない。
