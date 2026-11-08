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
