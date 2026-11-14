# SHO G2-W2（初版）：一文書のRaw Draft保存・再開・競合検出と引用Register

**2026-11-11 / Draft・Owner未受理。** [SHO #4](https://github.com/hat47x/sho-composer/issues/4) のS0縦切り（一文書の編集・保存・再開）と、[#19](https://github.com/hat47x/sho-composer/issues/19) の「SHO単体で成立する軽量執筆」・[#20](https://github.com/hat47x/sho-composer/issues/20) の同時変更境界を、**製品コードとして一度に小さく**実装した記録。TEI Studio統合・外部AI連携・OKF/SUI/Vaultは**完成条件に含めない**。

## 1. 何を作ったか（範囲）

| 成果物 | 中身 | 上限 |
| --- | --- | --- |
| `src/g2-document.cjs` | 一つのMarkdown文書を開き、著者の**raw bytesを編集正本**として編集・保存・close・再開するDocument Session | Editor Host/UI・Storage版・永続Occurrence IDは含まない |
| `src/g2-references.cjs` | 引用Register。**意図したSource／名目解決先／取得Byte列／Fingerprint（宣言と観測）／Review現在性**を別欄で保持 | 参照先の実解決・意味査読・MMI/TEI/OKF Resolverは含まない |
| `bin/sho-edit.cjs` | 最小CLI（open / replace / noop / draft / references / acquire / verify） | 対話UI・差分承認フロー・Plugin体系は含まない |
| `test/g2-document.test.cjs` | D01〜D20（保存・再開・同時変更・保存失敗・BOM/改行/未定義参照） | 実OS全race・Storage側の保証は対象外 |
| `test/g2-references.test.cjs` | R01〜R13（状態分離・明示取得・失効・Review現在性） | 外部取得の実環境は未実施 |
| `test/g2-edit-cli.test.cjs` | C01〜C09（別Processでの往復＝再起動） | 競合のCLI注入点は無く、競合はSession試験が担当 |

## 2. 保存契約（実装した最小原則）

1. **raw bytesが正本**。Parser/Index/Previewは派生。読み・編集・保存経路で原文を**整形・補完・正規化・再生成しない**。不完全Markdown、未定義Reference、BOM、CRLF/LF/CR混在、未知fence、HTMLコメント、末尾改行なしは保存しても変化しない。
2. **版を3つに分ける**。`disk`（open時点のR0：sha256/byteLength/BOM/EOL/観測fileIdentity）、`bufferGeneration`（編集中のR1、dirty flag）、`saved`（保存後のReceipt）。Storage版/fence/CASは実装しないので、全Receiptで `revision: 'unknown'` を保持する。
3. **競合は書込み前に拒否**。save前に独立FDで対象を再読取し、(a) sha256不一致、(b) 観測可能な`dev/ino`不一致、(c) 対象消失、を区別して `status: 'conflict'`・`effect: 'no-write'` を返す。 rename直前にもう一度対象を開いてidentityを再照合する（窗口は狭まるが閉じない）。
4. **no-op Saveは物理write 0**。bufferがbaseと同一でdiskも同一なら、書き込み用open・temp file・renameを**行わない**。write回数0と「temp fileが1つも作られていない」を独立に検証する。
5. **保存失敗は暗黙rollbackしない**。部分書込・readback不一致・rename失敗は `needs-reconciliation` とstage/effect/candidatePathを返し、部分ファイルを**削除・再試行・採用しない**。元文書は保持される。
6. **参照は文書保存を止めない**。参照解決・取得は明示操作のみ。参照先消失・root外・外部取得未設定はそれぞれ別stateで記録し、作業文書の保存は継続する。

## 3. 実行可能な独立Expected（抜粋）

| ID | 操作・負例 | 独立に観測すべき結果 |
| --- | --- | --- |
| D01 | BOM・CRLF/LF混在・未定義参照・HTMLコメント・graphviz fence・絵文字・末尾改行なしのRaw Draftを開く→1箇所だけ編集→保存→close→再開 | 元bytesのprefix/suffixが完全一致。BOM・混在改行・末尾改行なしが保存後も保持 |
| D02 | 変更なしのsave | 物理write 0、temp file 0件、mtime不変 |
| D03 | open後に外部エディターが書換え | `conflict/source-changed-since-open`、書込み0、外部版を保持、dirty bufferは保持 |
| D04 | 同一inodeのA→B→A | 検出できず`revision: 'unknown'`。**履歴無変更を主張しない** |
| D05 | 同bytes別Fileへpath差替え | identityが区別可能なら`conflict/source-file-identity-changed` |
| D06/D07/D08 | 部分書込失敗／rename失敗／候補readback改竄 | `needs-reconciliation`＋stage＋candidatePath。部分/候補Fileは残存、元文書不変、自動削除0 |
| D09 | 参照先を全部削除してからsave | 文書は保存され、参照状態は別欄 |
| D10 | open＋edit＋saveの間に参照targetを開くか | 参照target/external URLのopen 0（io注入でカウント） |
| D11 | BOM付き文書の編集 | `preserve`/`strip-one`の明示view。BOM byteは保存される |
| D13 | 非UTF-8文書 | strict decode不可でも**Raw Draftとして保存・byte-span編集できる**（解析不可≠保存不可） |
| D14 | 同文言2出現 | occurrence未指定なら`ambiguous-occurrence`。推測編集0 |
| D16 | 2MiB超過候補 | 候補File作成前に拒否 |
| R02/R03/R04 | 明示acquire：成功／target消失／root外 | fetched+digest／`unresolved`／`refused`を別stateで記録 |
| R05 | 外部URL | fetcher未設定なら`refused`。明示fetcherでのみ取得 |
| R07 | Review current→別bytes→stale、withdrawn→bytes復帰 | withdrawnは**復活しない**（A→B→Aで自動再資格化しない） |
| C02 | 別Processでreplace→verify | 保存Receiptのsha/byteLengthと実disk読取が一致（再起動） |
| C10〜C13 | **CLIプロセス境界**から外部同時変更・同bytes別File差替え・部分書込・rename失敗を注入 | exit 3（書込み0・元File保持）／exit 4（候補残存・元File不変）。製品コードにフック無し |

## 4. 実測

### GitHub Actions（exact HEAD `a903e28`、[run #42964724084](https://github.com/hat47x/sho-composer/actions/runs/42964724084)）

Ubuntu・Windowsとも **completed/success**、fail 0。

| Suite | Ubuntu | Windows | 注意 |
| --- | --- | --- | --- |
| 既存G1b Reader回帰 | 22 tests / **21 pass / 0 fail / 1 skip** | 22 tests / **20 pass / 0 fail / 2 skip** | OS固有の既存SKIPをPASSとしない |
| G2 Document Session | 20 tests / **20 pass / 0 fail** | 20 tests / **19 pass / 0 fail / 1 skip** | Windows skipはD17（POSIX FIFO専用） |
| G2 Reference Register | 13 tests / **13 pass / 0 fail** | 13 tests / **13 pass / 0 fail** | — |
| G2 Authoring CLI | 14 tests / **14 pass / 0 fail** | 14 tests / **13 pass / 0 fail / 1 skip** | Windows skipはC11（当該FSが`dev/ino`を区別して観測できない条件付きskip） |

`node --version` はCIで22。実Job logの `# tests / # pass / # fail / # skipped` を直接読んだ。

### ローカル（Windows、Node v24.19.0）

- `npm test`：**64 tests / 60〜61 pass / 0 fail / 3〜4 skip**。skipはPOSIX専用FIFO（D17・R17-03）とSUI opt-in H1。加えてD05は**当該FSが`dev/ino`を区別して観測できる場合だけ**競合を検出する合格条件とし、観測不能なら`t.skip`する（既存W15と同じ扱い）。よってskip数は実行ごとに3〜4で変動する。
- 既存experiments（G2-P Planner／G2-W1 Writer／Save As preflight／E0-MAP）：**62 tests / 59〜61 pass / 0 fail / 1〜3 skip** で退行なし。

**誤認防止**：CI成功は「このcommitの試験が再現された」ことの証拠であり、**製品受入・Owner受理・正式Writer完成ではない**。WindowsのD17・Reader/POSIX FIFO系SKIPは、Windows Named Pipeや全特殊Fileの安全性を主張しない。

## 5. 未実施（G2-W2の残りとG3以降）

| 項目 | 状態 |
| --- | --- |
| W2-N 新規Save AsのRoot/Grant/realpath認可 | 名目preflightのみ。`saveDraftAs`は別File作成・既存拒否まで |
| W2-E1 既存文書の条件付き更新 | 版fence/CASが無いため、競合時は**上書きせず**別Draftを促す。atomic replaceは保証しない |
| Storage版/fence/CAS・ABA・クラッシュRecovery・fsync耐久 | NOT RUN（[#20](https://github.com/hat47x/sho-composer/issues/20) G3） |
| Editor Host（dirty buffer・IME・Undo・選択→byte spanの実接続） | NOT RUN（[#2](https://github.com/hat47x/sho-composer/issues/2)／[#19](https://github.com/hat47x/sho-composer/issues/19)） |
| MMI `![[...]]`の実解決（Excel/CSV範囲・Provenance） | MMI Owner。本実装では`unknown-syntax`として保持し、**自動展開しない** |
| TEI/SUI/OKF/外部AI/Vault同期・納品 | NOT RUN。完了条件に含めない |
| Owner受理・正式API確定 | 未実施 |

## 6. 判断を要する提案（Issueへ分離）

後続実装の実行チケット（A-01〜A-05／B-01〜B-03／C-01〜C-04／D-01〜D-02／E-01〜E-04、各々の独立Expected・証跡・Done means・非目標）は
[SHO_G2_NEXT_EXECUTION_TICKETS_2026-11.md](SHO_G2_NEXT_EXECUTION_TICKETS_2026-11.md) に整理した。**最初の3手はA-01（Root/Grant/realpath認可）→A-02（部分候補のRecovery操作）→A-03（相対リンク影響の製品Preflight）**。

- **Editor高度化**（CodeMirror 6/ProseMirrorのA/B、IME・Undo・選択変換、dirty bufferの自動保存方針）→ [#2](https://github.com/hat47x/sho-composer/issues/2)／[#19](https://github.com/hat47x/sho-composer/issues/19)
- **Storage/競合の強保証**（版token・fence/CAS・部分File Recovery・Vault/Cloud）→ [#20](https://github.com/hat47x/sho-composer/issues/20)
- **Writer受入の追加負例**（W2-N/E0/E1の独立Expected、CLI競合注入点）→ [#4](https://github.com/hat47x/sho-composer/issues/4)
- **重い参照の明示Preview**（Excel/PDF/Webのscope・timeout・cache・失敗表示）→ [#19](https://github.com/hat47x/sho-composer/issues/19)／[#4](https://github.com/hat47x/sho-composer/issues/4)

### 本PRで解決した未決事項（#4の質問A/Cに対する回答）

- **CLI経由の競合注入点**：製品コードにフックを足さず、**test-onlyの `--require` preload**（`test/helpers/cli-io-hook.cjs`）で子プロセスの `node:fs` を差し替える方式を採用。`SHO_TEST_HOOK=conflict-content|conflict-identity|partial-write|rename-fail` と `SHO_TEST_TARGET` で作動し、未設定時は完全に無効（C14で確認）。C10〜C13がCLIプロセス境界からの競合・部分書込・rename失敗を検証する。
- **no-op Saveの二重断定**：write回数0に加え **temp file 0件・mtime不変** も独立検証する（D02・C03）。
- **引用Registerの副作用**：文書保存に副作用を要求しない（DCM-01準拠）。Registerの保存は任意Export/Import（R11）のみ。

## 7. 後続チケットの実装状況（2026-11-11 追補）

| チケット | 状態 | 成果物／テスト |
| --- | --- | --- |
| A-01 Root/realpath認可 | **実装済み** | `src/g2-authorization.cjs`／`test/g2-authorization.test.cjs`（A-01a〜g） |
| A-02 候補Recovery | **実装済み** | `src/g2-recovery.cjs`／`test/g2-recovery.test.cjs`（A-02a〜e） |
| A-03 Save As Preflight | **実装済み** | `src/g2-relocation.cjs`／`test/g2-relocation.test.cjs`（A-03a〜c） |
| A-04 Occurrence/Document Identity | **決定案のみ（未受理）** | `ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md` |
| A-05 CLI障害注入の常設化 | **実装済み・CI常設** | `test/helpers/cli-io-hook.cjs`／C10〜C14 |
| B-01 条件付きSave（合成token） | **実装済み（fenceではない）** | `src/g2-storage.cjs`／`test/g2-storage.test.cjs`（B-01a〜g） |
| B-02 公開・耐久性の限界測定 | **実装済み（保証ではない）** | `test/g2-durability.test.cjs`（B-02a〜e） |
| B-03／C-01〜C-04／D-01〜D-02／E-01〜E-04 | **未着手** | チケット文書に独立Expectedのみ |

**実装中に発見・修正した実バグ**：Windowsで`statSync`の`ino`が`Number.MAX_SAFE_INTEGER`を超え、identity比較が「不明」に落ちていた（`{ bigint: true }`と文字列化で厳密化）。rename後のreadback失敗が汎用catchに落ちて`effect: source-file-unchanged`と言い得た（`published-readback-failed`として`source-file-replaced-content-unverified`を返すよう修正）。

**Claim ceiling**：本実装は「一つのMarkdown文書を開き・編集し・保存し・閉じて・別Processで再開できる」ことと、「その経路で原文byte・BOM・改行・未定義参照を保ち、外部同時変更を検出して書込みを拒否し、保存失敗を要照合として報告できる」ことを示す。加えて、**root認可（realpath比較による拒否）**、**人間の明示操作による候補Recovery**、**名目リンク比較のみのSave As Preflight**、**合成tokenによる条件付き判断**、**公開段階の限界測定**を示す。Editor完成・Storage保証（fence/CAS/原子的公開/耐久性）・意味査読・納品・Owner受理は**示さない**。
