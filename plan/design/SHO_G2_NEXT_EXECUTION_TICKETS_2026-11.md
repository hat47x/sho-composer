# SHO G2→G3→Editor Host：後続実装の実行チケット（2026-11-11）

**Draft・Owner未受理。** 本文書は [PR #30](https://github.com/hat47x/sho-composer/pull/30) の初版G2（一文書のRaw Draft保存・再開・競合検出・引用Register）の**次の作業を、後続の実装者が順番に消化できる形**にした実行チケットである。新しいGate名・第二正本・共通Host/Registryは作らない。各チケットのOwnerは既存Issue（[#2](https://github.com/hat47x/sho-composer/issues/2)／[#4](https://github.com/hat47x/sho-composer/issues/4)／[#19](https://github.com/hat47x/sho-composer/issues/19)／[#20](https://github.com/hat47x/sho-composer/issues/20)）。

> **2026-11-11 更新**：A-01／A-02／A-03／A-05 と B-01／B-02 は**実装済み**（後述の「実装状況」列と各チケット末尾の実装メモ）。A-04 は決定案のADRを提示済みで**未受理**。B-03／C／D／E は**未着手**。

## 0. 現在地（このチケット群の前提）

| 既に実装済み（PR #30＋後続commit） | まだ無いもの |
| --- | --- |
| 一文書のopen→edit→save→close→再開（raw bytes正本） | Editor Host（VS Code/デスクトップUI） |
| no-op Saveの物理write 0 | 永続Occurrence ID・Document Identity（A-04は決定案のみ） |
| 外部同時変更の検出と書込み拒否 | 実Storage版/fence/CAS・原子的公開・耐久性の保証 |
| 保存失敗の `needs-reconciliation`（部分候補を保持） | MMI/TEI/OKF参照Resolver・意味査読 |
| 引用Register（意図／名目解決先／取得Byte列／Fingerprint／Review） | Vault/Cloud/Obsidian同期・納品 |
| CLI経由の障害注入（`test/helpers/cli-io-hook.cjs`） | B-03 F0→F1、C-01〜C-04、D-01〜D-02、E-01〜E-04 |
| 明示的な別Draft保存（`saveDraftAs`） | — |
| **A-01 Root/realpath認可**（`src/g2-authorization.cjs`） | — |
| **A-02 部分候補のRecovery**（`src/g2-recovery.cjs`） | — |
| **A-03 相対リンク影響Preflight**（`src/g2-relocation.cjs`） | — |
| **B-01 合成版tokenの条件付きSave**（`src/g2-storage.cjs`） | — |
| **B-02 公開・耐久性の限界測定**（`test/g2-durability.test.cjs`） | — |

**証跡の型**：各チケットの「完了」は、**exact HEAD の GitHub Actions（Ubuntu/Windows）が success で、実Job logの `# tests/# pass/# fail/# skipped` を読めること**をもって主張する。ローカルPASS・1OS成功・過去のCI成功は現在の資格にしない。

## 1. 利用できる既存ツール（次実装者はこれを使う）

| ツール | 用途 | 使い方 |
| --- | --- | --- |
| `src/g2-document.cjs` | 文書Session。`io` 注入で全FS操作を観測/差し替え可能 | `openDocument({ path, authorizedRoot, io })` |
| `src/g2-authorization.cjs` | Root/Grant/realpath認可。**拒否しかしない** | `createGrant(root)` → `evaluateTarget(grant, path)` |
| `src/g2-recovery.cjs` | 部分候補の inspect/adopt/discard | `inspectCandidate(...)`／`adoptCandidateAs(...)`／`discardCandidate(...)` |
| `src/g2-relocation.cjs` | Save Asの名目リンク影響 | `inspectSaveAsLinkImpact({ sourceBytes, sourceDocumentPath, saveAsDocumentPath, grant })` |
| `src/g2-storage.cjs` | 合成版tokenと条件付きSave（**fenceではない**） | `observeRevision(...)` → `conditionalSave(...)` |
| `src/g2-references.cjs` | 引用Register | `createReferenceRegister({ root, fetcher })` |
| `bin/sho-edit.cjs` | 実CLI。exit 0/2/3/4/5 | `recover`／`relocate`／`--root` を追加済み |
| `test/helpers/cli-io-hook.cjs` | **CLIプロセス内へ競合・部分書込・rename失敗を注入** | `node --require .../cli-io-hook.cjs bin/sho-edit.cjs ...` と `SHO_TEST_HOOK`／`SHO_TEST_TARGET` |
| `experiments/g2_byte_patch/plan.cjs` | 純粋byte Patch Planner（test-only） | Planner単体の負例に使う |
| `experiments/e0_editor_map/map.cjs` | Editor UTF-16選択→raw byte span（test-only） | Editor接続前に再度確認 |


---

## 2. Track A：G2-W2 完成（Owner：[#4](https://github.com/hat47x/sho-composer/issues/4)）

### A-01 Root/Grant/realpath認可の導入（W2-N前提）

- **状態：実装済み（A-01a〜j3、13 tests、両OS CI green）。root未指定時の既定は Owner代理判断で決定済み。**
- **成果物**：`src/g2-authorization.cjs`／`test/g2-authorization.test.cjs`。
- **代行判断（2026-11-11）**：Grantは**既定では任意**。固い保証が必要な呼出し側は `requireAuthorizedRoot: true`／`--require-root` を指定し、root未指定なら open時に `authorization-missing` で拒否する。既定を必須にはしない（一文書フローと既存D01–D20が壊れ、Owner未受領の挙動変更になるため）。詳細は [SHO_G2_OWNER_PROXY_DECISIONS_2026-11.md](SHO_G2_OWNER_PROXY_DECISIONS_2026-11.md)。
- **目的**：`save`／`saveDraftAs` の前に、**許可Root・resolved realpath・symlink race**を検査し、root外・未認可パスを書込み前に拒否する。
- **依存**：なし（最初にやる）。
- **触るファイル**：`src/g2-document.cjs`（preflight拡張）、`test/g2-document.test.cjs`。
- **最小実装**：`openDocument({ authorizedRoot })` を追加。open時とsave前に `realpathSync` で実解決先を取得し、(a) root外、(b) open時点とsave時点でrealpath不一致、(c) 親directoryがsymlinkで別rootへ逸脱、を区別。`status: 'conflict'`／`'indeterminate'` と `reason` を返す。
- **root未指定時の既定**：**Owner代理判断（2026-11-11）で「任意」に決定**。`--require-root`／`requireAuthorizedRoot: true` で固い保証を選べる（A-01j〜j3、C22〜C24）。未指定時は Receipt が `authorizedRootProvided: false`・`authorizationRequired: false` を常に明示する。
- **独立Expected**：
  - A-01a root内の通常documentは保存成功（従来D01と同一）。
  - A-01b `../outside/x.md` は open時に `outside-authorized-root` で拒否。
  - A-01b2 root外へのDraftは `conflict/outside-authorized-root`、書込み0・File作成0。
  - A-01c open後にdocument pathの親を別dirへのlinkへ差替え→saveは `conflict/resolved-path-changed`、書込み0。
  - A-01d realpath取得不能は `indeterminate/preflight-resolve-failed`、書込み0。
  - A-01e root未存在/非directoryは typed error。
  - A-01f 未作成targetは最も近い存在する親経由で解決（Draft事前認可）。
  - A-01g Grant無しは従来動作＋`authorizationBasis: not-asserted-by-caller`。
  - A-01h no-change saveもGrantを再評価（root外では `target-outside-authorized-root`・書込み0）。**並び順の事実**：要求pathが消えている場合は read fact として `target-missing-before-save` を優先する。
  - A-01i root内Draftは作成され、既存は上書きしない。
  - A-01j `requireAuthorizedRoot: true` でroot未指定は open時に `authorization-missing`（A-01j）。root付きならA-01aと同一（A-01j2）。Receiptは `authorizationRequired` を明示（A-01j3）。
- **証跡**：両OSCI、新規テストIDを実Job logで確認（A-01 10/10、fail 0）。
- **Done means**：root外・symlink差替え・realpath不能・no-change時のroot外の各負例が両OSでPASSし、既存D01–D20が退行なし。
- **非目標**：OS権限モデル全体・ACL・ネットワーク認可。**やらないこと**：root判定を「見た目のパス文字列」で済ませない（realpathを見る）。

### A-02 部分候補の Recovery 操作

- **状態：実装済み（A-02a〜e、8 tests、両OS CI green）。**
- **成果物**：`src/g2-recovery.cjs`／`test/g2-recovery.test.cjs`／`sho-edit recover`。
- **目的**：`needs-reconciliation` で残った `*.sho-tmp-*` を、人間が **inspect / recover（別名採用）/ discard** できる明示操作にする。自動削除・自動再試行は作らない。
- **触るファイル**：`src/g2-document.cjs`（または新規 `src/g2-recovery.cjs`）、`bin/sho-edit.cjs`（`recover` サブコマンド）、テスト。
- **最小実装**：`inspectCandidate(path)`（byte/digest/完全性）、`adoptCandidateAs({ candidatePath, targetPath })`（**新規のみ**・既存拒否）、`discardCandidate({ candidatePath, confirm: true })`（明示確認フラグ無しなら拒否）。
- **独立Expected**：
  - A-02a 部分候補は `inspect` で digest/byteLength/「完全でない」が判る。
  - A-02b `adoptCandidateAs` は既存targetを**上書きしない**。
  - A-02c `discardCandidate` は confirm 無しで拒否。confirm ありで削除し、削除済みを記録。
  - A-02d adopt後に `verify` で実disk読取が一致。
- **Done means**：D06–D08で残した候補を、人の明示操作だけで採用/破棄できる。
- **非目標**：GUI・Undo履歴・復元の自動判定。

### A-03 相対リンク影響の製品Preflight（W2-N）

- **目的**：`saveDraftAs` 実行前に、**同じraw bytesでも移動先Directoryで相対hrefの名目参照先が変わる**ことを利用者へ提示する（[Draft #28](https://github.com/hat47x/sho-composer/pull/28) のSAS-01〜11を製品経路へ）。
- **触るファイル**：`src/g2-references.cjs`（`nominalRelocationImpact` 追加）、`bin/sho-edit.cjs`（`draft` に `--preview-links`）。
- **最小実装**：`experiments/g2_saveas_preflight/relocation.cjs` の `classifyHref` を**製品側へ移設**（test-only実験はそのまま残す）。実Fileは開かない。`requires-review` を提示し、自動修復はしない。
- **独立Expected**：
  - A-03a `docs/a/report.md`→`drafts/b/report.md` で `./img/x.png` の名目参照先が変わる。
  - A-03a' 同Directory別名なら名目参照先は同じでも **Document Identityは引継がない**と表示。
  - A-03b `#fragment` は `requires-review`、外部URLは `unassessed`、root外/percent/queryは `unknown`。
  - A-03c 原文SHA不変・Link文字列不変でも、上記提示が出る。
- **Done means**：Save As候補表示に「 Raw一致／参照の現在資格は再審査／元Doc Review自動継承0」の3行が出る。
- **非目標**：リンク修復の自動適用・OKF Concept ID移管・TEI/SUI意味の継承。

### A-04 Occurrence/Document Identity の設計決定

- **状態：Owner代理判断として採択（案(b)）。実装変更なし。Owner本人の受領はまだ。**
- **成果物**：[ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md](ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md)。
- **代行判断（2026-11-11）**：**(b)「IDを持たずbyte spanを都度解決」を採択**。永続Occurrence ID・Document IDは発行しない。MOVE/COPYや外部Editor往復で組が変われば関係は切れ、「前回と同じ出現か」は判定しない。
- **理由**：IDを発行すると「不明」を「既知」に見せ、別出現へのReview適用・別文書への出典引継ぎを招く。(a)は同一内容の別文書を同一視しA→B→Aで履歴を偽装する、(c)は実Storage契約が今存在しない。
- **提示した比較**：(a) sidecar JSONにcontent-addressed ID、(b) 記載位置のbyte spanを都度解決（ID無し）、(c) 外部Storageの版token。**同一URL別掲載・MOVE/COPY・A→B→A・外部Editor往復**の各ケースで何が保証できるかの表。
- **推奨**：(b)。永続IDを発行すると「不明」を「既知」に見せてしまい、別出現へのReview適用・別文書への出典引継ぎを招くため。
- **独立Expected**：DV-SHO-01/02（[#4](https://github.com/hat47x/sho-composer/issues/4#issuecomment-6572500749)）の「出現同一性」を、各案がどこまで満たすかを明記済み。
- **Done means**：Owner（代理）が1案を採用し、ADRとして残る。**採用前に永続IDを実装しない**（現在も未実装）。
- **撤回条件**：利用者が「前回レビューした出現を追跡したい」と明確に要求し、誤継承を防ぐ設計が独立Expectedで示された場合。
- **非目標**：共通Registry・中央IDサービス。

### A-05 CLI競合注入の常設化（実装済み・維持）

- `test/helpers/cli-io-hook.cjs` と C10–C14 を**常設**する。以降のWriter変更では、このフックで「CLI経由の競合・部分書込・rename失敗」を毎回確認する。
- **実装メモ**：`SHO_TEST_HOOK=conflict-content|conflict-identity|partial-write|rename-fail`。`conflict-identity` は注入が実際に発火したことを `<doc>.hook-fired` で示す（未発火と「注入したが保存された」を取り違えないため）。
- **Done means**：CIに含まれ、後続PRで退行させない（`sho-g2-document.yml` の `test:followup`／`test:cli` で実行）。

---

## 3. Track B：G3 Storage（Owner：[#20](https://github.com/hat47x/sho-composer/issues/20)）

### B-01 版token/fenceの導入（条件付き更新）— 実装済み（合成tokenまで）

- **状態：合成tokenと条件付き判断を実装。実Storage fenceは未実装。**
- **成果物**：`src/g2-storage.cjs`、`test/g2-storage.test.cjs`（B-01a〜g）。
- **目的**：W2-E1（既存文書の明示差分Save）を、**Storageが供給する版**で条件付き更新する。版が無い環境では従来通り**上書きせず別Draft**。
- **実装した形**：`observeRevision({ filePath })` が `{state:'observed', token}` または `{state:'unknown', reason}` を返し、`conditionalSave({ filePath, expectedRevision, bytes, writer })` が **saved / conflict / indeterminate の3状態のみ**を返す。**書込みは呼出し側の `writer` に委譲**（このmoduleは公開しない）。tokenは `kind: 'composite-observation-not-a-fence'`。
- **独立Expected（実測）**：
  - B-01a 版token一致→`saved`（writerが1回呼ばれる）。
  - B-01b 版token不一致→ `conflict/revision-fence-rejected`、書込み0・実File不変。
  - B-01c token不明（target欠落/未指定/別kind）→ `indeterminate/revision-unknown`、書込み0。
  - B-01d/e A→B→Aは依然検出できないことを `coverage.abaRewriteDetected=false` と `coverage.compositeTokenIsAFence=false` で明示。
  - B-01f このmodule自身はFileを開かない／書かない（io注入で確認）。
  - B-01g `openDocument` の `disk.sha256` と token が整合する。
- **Done means**：条件付き更新の3状態（成功/競合/不明）が両OSで区別される（CIで確認）。
- **残り**：実Storageが供給する真のversion fence/CASへの置換。**合成tokenをfenceと呼ばない**（Receiptが毎回そう言う）。
- **非目標**：分散Tx・第二Storage正本・独自DB。

### B-02 原子的公開と耐久性の限界測定 — 実装済み

- **状態：限界測定として実装。保証は追加していない。**
- **成果物**：`test/g2-durability.test.cjs`（B-02a〜e）＋`src/g2-document.cjs` の `published-readback-failed` 分岐。
- **実装した形**：rename後のreadbackが**失敗**した場合を、`needs-reconciliation/published-readback-failed`・`effect: source-file-replaced-content-unverified`・`failedStage: published-readback` として明示（従来は汎用catchに落ちて `source-file-unchanged` と誤って言い得た）。これも**修正**であり、耐久性の保証ではない。
- **独立Expected（実測）**：B-02a rename前中断で元File不変・候補残存。B-02b rename後のreadback失敗で「置換済み・内容未検証」。B-02c directory fsyncは `performed|unsupported|failed` のいずれかで、`durabilityVerified=false`。B-02d CLIプロセスが消えた後の部分候補を別プロセスが `inspect` できる。B-02e coverageが測った以上のことを言わない。
- **Done means**：B-01と合わせて「atomic replaceは保証しない」ことをReceiptが常に言う。
- **非目標**：fsync/renameの原子的性の**実証**、クラッシュRecoveryの自動化。

### B-03 Vault/同期・Obsidian相互運用（F0→F1）

- **目的**：SHO↔他Editor往復、同期フォルダ、Obsidian wikilink/embedの原文保持。
- **独立Expected**：PV-01〜PV-11（[#20](https://github.com/hat47x/sho-composer/issues/20)）をそのままテストIDとして実装。特にPV-03（他Editor変更時に無言上書き0）はA-01/B-01と結合。
- **Done means**：F0の固定文書往復が両OSでPASS。F1/F2は別資格。

---

## 4. Track C：Editor Host（Owner：[#2](https://github.com/hat47x/sho-composer/issues/2)／[#19](https://github.com/hat47x/sho-composer/issues/19)）

### C-01 実Editor選択→raw byte spanの接続（E0-V）

- **目的**：実Editor（まずVS Code）の `uri/version/isDirty/selection/offsetAt/positionAt` を取得し、**Editor全文が原文raw bytesと厳密同値な場合だけ** `experiments/e0_editor_map/map.cjs` の変換でbyte spanを作り、`src/g2-document.cjs` の `splice` へ渡す。
- **触るファイル**：Editor extension（新規）＋`src/g2-document.cjs` は変更不要（APIが既に `splice({startUtf16,endUtf16,text,bomView})` を提供）。
- **独立Expected**：E01〜E17（[E0設計](plan/design/SHO_E0_EDITOR_SELECTION_UTF16_TO_SOURCE_BYTES_2026-11.md)）を実Editorで再実行。dirty buffer・旧SHA・正規化ズレ・surrogate splitは拒否。
- **Done means**：実VS Codeで「選択→局所編集→保存→再Open」が通り、非対象byteが不変。
- **非目標**：独自Webview・共通State Engine（実測で不足が判明するまで必須化しない）。

**2026-11-29 実証更新（PR #54）**：固定HEAD `a227cf9580f97b5430063f91f25e1d77728376e2` のCI 7/7成功。[実Hostのrun 46261942900](https://github.com/hat47x/sho-composer/actions/runs/46261942900) でNode 21/21、実VS Code 1.144.0/Linuxのreceiptを確認。既存mapper＋DocumentSessionを実Editor選択に接続し、BOM・CRLF・絵文字・重複文字列の第二出現を保持して、局所編集→Undo/Redo→対象タブ閉鎖→SHOの明示保存→独立raw再読取→実Editor再表示まで成立した。TextDocumentは閉じたタブとは寿命が別で、同一objectの再利用時には版増加と全文一致を検査した。**C-01の限定縦断は成立**。ただしE01〜17の全負例を実Hostで再現したわけではなく、Windows実Host、人間による承認、VS Code自身の保存、製品Editorの採用は未実証。正式TEI Sourceの受理はTEI #4583に残す。

### C-02 dirty buffer・autosave方針（Owner判断）

- **目的**：未保存bufferの扱いを決める。現状はclose/クラッシュで失われる（明示済み）。
- **最小実装（判断後の選択肢）**：(a) autosave無し＋復元なし（現状）、(b) 明示「下書き保存」で `saveDraftAs`、(c) 一定時間後の自動別Draft。**勝手に(b)/(c)を増やさない。**
- **独立Expected**：ED-05（IME未確定中にIndex/Diagnostic後着）を、Editorの世代固定で検証。
- **Done means**：Ownerが方針を決め、実装がそれに一致する。

**2026-11-29 実証更新（PR #54）**：同じ固定HEADの実Hostで、実VS Code bufferの未保存変更、複数選択、native Undo後の旧編集候補・遅延診断の拒否を検証済み。選択移動のみでは文書全体の診断を失効させない。これは現在のclean-only Adapterにおける拒否試験であり、未保存bufferの双方向同期を実装したものではない。autosave方針は変更しない。

**次の受入条件**（GUX-3→GUX-4、およびTEI #1551/#2497の型付き投影・表示切替との接続）：

- 文書制作コアを共有し、Editor表示の切替によって同じ編集セッションを作り直さない。原文・編集世代・履歴・dirty状態と表示言語・表示順・フォーカスを区別する。
- 型付き表・フォーム・個別Editorからの操作は、選択されたTEI Reader/Role/型/Operationの契約を通じて同じ局所編集経路に渡す。表示ラベルや行番号だけで対象を特定しない。TEI管理Sourceの正式保存・業務DB更新を通常Markdown Writerで代替しない。
- 実IME入力のcomposition開始・更新・確定・取消を実Editorで観測し、未確定中の診断/補完・表示切替による入力の上書きや選択喪失を検査する。合成イベントだけを実IMEの成功にしない。表示更新だけなら原文・履歴を変更しないこと、確定編集後は旧候補を拒否することを独立期待とする。
- 製品Editor候補の比較では、既存の軽量なソース表示と標準Markdown編集を保ち、CodeMirror 6は比較候補とする。VS Code実Hostの試験結果を製品Shellの採用に転用しない。TEI型付きUIの成熟した部品から利用し、第二の意味Parser/Writer/状態正本を設けない。

#### C-02a 診断入力と結果の対応（PR #54、実験段階）

- 文書全体の診断では、開始時に確定した原文のbyte列と編集世代を取得する。非同期処理は編集中の文書を読み直さず、その時点の原文を受け取る。実験Adapterの `getSourceBytes()` は呼び出しごとに独立したコピーを返す。これはローカル処理のためのAPIであり、外部送信の許可ではない。
- 結果表示に先立ち、文書の所在・Editorの版・編集世代を照合する。選択範囲の移動は文書全体の診断を失効させないが、Undoで原文が元に戻っても旧診断を復権させない。EV05〜EV07が独立期待。CI再確認前は実証済みとしない。
- TEIの構造診断については、文書の現在性と意味上の現在性を分ける。後者にはTEI Readerが返す既存のSource/Model/World/Role・Plugin・依存関係の情報を利用する（具体的な識別子の形は実契約確認後に決定）。値の一致だけでは依存関係の一致を認めない。SHOは独自の依存管理機構を設けない。
- #1127の標準操作・Query・Native SQL・個別コード混在を対象に、同一原文のまま参照RelationやOperation契約が変わる場合、関係する診断・補完のみ更新し、古いプレビューから編集を実行しない。#1551の表示言語のみの変更では原文、履歴、操作の意味を維持し、表示ラベルだけの再取得を許容する。
- 最初のTEI接続試験では同一文書内に説明用の表と明示的な構造定義の表を置く。実Readerが返す対象Role・意味ID・原文範囲から局所変更候補を作成し、対象外のbyte列の一致を別途確認する。正式なTEI Source受理は #4583 に委ねる。診断、変更候補、編集中の原文への反映、正式受理、業務DB更新を区別する。
- 既定は明示保存のまま。実IME、未保存状態の双方向同期、製品WYSIWYG、実TEI Readerの接続は別途検証する。実験のclean-only制限を製品Editorの仕様に固定しない。

#### C-02b TEIの一セル編集との接続試験（着手条件の具体化、未実行）

2026-11-29のTEI側 [優先順位の正本](https://github.com/hat47x/tei-platform/blob/main/plan/NOW.md) と [Reference試験](https://github.com/hat47x/tei-platform/blob/main/reference/studio-authoring/stage-required-source-accept.mjs) を照合した。対象は [TEI #4583](https://github.com/hat47x/tei-platform/issues/4583) の一セルに揃える。Reference試験の `semantic/studio/inspection-response.tei.md` は隔離Workspace内の相対パスであり、TEIリポジトリのmain直下のファイルではない（直接取得は404）。実Workspaceの入手・版固定を先に行う。SHO独自の合成FenceをTEIの正式構文として扱わない。

| 段階 | 入力と期待 | 検証境界 |
| --- | --- | --- |
| T01 原文・意味 | 固定WorkspaceのSource、`studio.inspection_response.snapshot_fingerprint`、`required=false`。Readerで認識した意味IDと原文の出現位置を照合する。 | Readerによる読取。行文字列の検索だけでは対象を確定しない。 |
| T02 候補 | 既存 `set-attribute-required` の操作で `true` を提案し、`baseModelRevision` と対象IDを照合する。 | 既存Referenceの候補形式は参考。製品Hostの契約として固定しない。 |
| T03 Preview | 既存Shared AcceptanceのPreviewで対象パス、置換前 `no`、置換後 `yes` を確認。Source Index等から一意の範囲と原byteを確定できる場合のみ、SHOの局所編集候補へ渡す。 | Previewは書込み権限ではない。範囲・版・Roleが不明なら編集を止める。 |
| T04 原文保全 | 隔離したローカル編集バッファだけに局所変更。対象外byteが同一で、変更前後の元Workspaceの物理ファイルが不変。 | SHOのWriterをTEIの正式Acceptの代用にしない。 |
| T05 失効 | 同じ文字列の説明表、同名別Source、移動済みSource、原文A→B→A、依存Operator変更、表示言語のみの変更を分ける。 | 対象・意味・世代の不一致は拒否。表示変更だけなら原文・履歴を不変に保つ。 |
| T06 正式受理（別レーン） | 現在のWorkspace・意味ID・Source Index・Model Revision・Writer Grant・Review指紋を再解決し、正規Operationで受理して再読込。 | #4583が担当。製品Host未対応ならunsupported。結果不明時はOperation identityによる結果照会なしに再送しない。 |

T01〜T05の最初の試行は読み取りとローカル候補に限定し、TEI側の実装を待つ必要がない範囲を先行する。ただし実Readerから必要な範囲情報を取得できない場合は、明示的な不足として記録し、文字列検索による迂回路を製品化しない。T06の正式受理やStage1→Stage2の生成成功、業務DB更新は別資格とする。

他レーンとの整合：TEI #1127（標準OperationとNative SQL・個別コードの併存）、#2500（編集から更新への逆写像）、#2622（SmartDB）、#1551（型と表示）、LANSA GUI/DSL調査の方針に沿い、標準的な編集部品は既存契約から生成する。SHOで新しいDSL・独自型体系・依存Registry・第二Writerを増やさない。低スペックPCのソース編集は軽い経路として維持する。

**実行停止線**：PR #54の f34077f5 はCI 8件失敗、実HostとE0-MAPの3ジョブログ取得は404。直近の正常HEAD a227cf95 以降の文書のみの差分でも全体失敗が起きており、原因は未確定。CIまたは独立環境で既存EV05〜EV07の回帰を確認するまでは、新規のAdapter実装を積み重ねず、この接続試験の準備と検証環境の復旧を優先する。

**2026-11-30 検証用Workspaceの特定と局所回帰（ET01〜ET05）**：TEIの [.github/workflows/tei-studio-stage-reader-bundle-ci.yml](https://github.com/hat47x/tei-platform/blob/main/.github/workflows/tei-studio-stage-reader-bundle-ci.yml)（blob b7e5e7af）と [stage-required-source-accept.test.mjs](https://github.com/hat47x/tei-platform/blob/main/reference/studio-authoring/stage-required-source-accept.test.mjs)（blob b8757a48）に、隔離WorkspaceのmanifestとSourceを生成する実手順がある。manifestは `workspace: studio_reader`、`formatVersion: 1`、`sources: [semantic]`、`languages: [tei.authoring/v1]`。Sourceは `<!-- tei: data InspectionResponse in studio -->` と attribute/type/required/display の表。これは実Referenceの構文であり、独自の仮Fenceではない。

SHOの既存mapper・patch planner（blob a890916a / ce77c823）を取得してローカル転記後にGit blob SHA一致を確認し、Node v22.16.0で追加の5試験のみを実行して5/5成功。ET01は元のLF Source、ET02はBOM/CRLF・日本語・同一行の説明例を前置した変種、ET03は正確な位置だけでは説明例と定義を識別できないことを明示、ET04は改行正規化拒否、ET05は旧digest拒否。ET02の変種をTEI Readerが受理するかは未検証。実装の位置変換・変更計画のみで、Source保存も実Readerも実Hostも実行していない。ET03は負例を拒否したという意味ではなく、誤った位置を渡せば例にも変更計画を作れるという限界を観測した試験である。

TEI [#6201](https://github.com/hat47x/tei-platform/pull/6201) はマージ済み。選択Inspectorの条件付き再InspectはSnapshotInspectionService等の資格を要求し、旧投影を現在Sourceの確認に流用しない。T01/T03では実Readerの意味ID・Source Index・現在性を利用する。型付き操作、原byteの一意範囲、書込みGrant、正式受理は別の条件。TEI側のSource位置情報が行のみの場合はbyte範囲を推測しない。

ローカルGitHub cloneはDNS解決不可、PR #54の従来CIは8件失敗。EV05〜EV07の実DocumentSession連携は未再検証のまま。今回の回帰追加は既存純粋関数を使う試験だけで、Adapterや製品コードは変更していない。

#### C-02c 原文位置の受渡し：実装照合と不足契約（2026-11-30）

TEI main の実装を確認した結果、T01〜T04の不足箇所は、Reader内部でのセル位置の解決ではなく、**解決されたセル位置を、SHOから利用できる読み取り専用の契約として受け渡す経路**にある。

| 既存実装 | 確認できたこと | そのまま編集に利用できない理由 |
| --- | --- | --- |
| [Workbench Source Locations](https://github.com/hat47x/tei-platform/blob/main/reference/tei-studio-workbench/source-locations.ts)（431c11ef） | Subject、Role、相対パス、start/end.byteOffset、artifactFingerprint、Catalogとの照合。 | 属性定義の観測範囲であって、requiredセルの範囲とは限らない。Indexの網羅性、原byte、書込資格は未確認。 |
| [requiredMarkdownCell](https://github.com/hat47x/tei-platform/blob/main/tools/reference-shared-acceptance/set_attribute_required.go)（76f39396） | 既存ScanTEIMarkdownDocument/ParseDataTableでData ID・属性ID・required列を解決し、1件のAnchorと原byteを照合。 | Referenceのpackage main内部に留まる。replaceAttributeRequiredCellはAnchorを使うが戻り値は変更後byte列と旧テキスト。 |
| [SourceEdit](https://github.com/hat47x/tei-platform/blob/main/tools/reference-shared-acceptance/edit.go)（b9c85d71）と[Preview](https://github.com/hat47x/tei-platform/blob/main/tools/reference-shared-acceptance/pipeline.go)（6027133c） | path、layer、before/afterFingerprint、inserted/removedText、候補・Model Revision、意味差分・影響。 | JSONに局所byte範囲がない。before/after byte列は内部フィールド。複数操作はファイル単位に集約され、テキストだけから各操作の位置を復元できない。 |

**接続案（新しい公開仕様ではなく、#4583担当との合意・実装確認が必要）**：既存の一セル解決器をTEIの正規Go Operationから読取り専用で利用し、意味IDと操作、選択されたSourceの所在・版、開始/終了byte位置（半開区間）、照合済み旧byte・変更候補、変更前後の指紋を同一Attemptとして取り出せるようにする。既存Previewの互換性を保つ。複数操作の場合は各範囲の基準版・適用順序が必要になるため、最初の接続は一操作・一ファイル・一セルに限る。Indexで観測された属性の範囲や行番号をセルの範囲へ読み替えない。SHOは受け取った位置を既存DocumentSessionとG2-Pで検査するだけとし、同じMarkdown Readerを再実装しない。Reference CLIの製品Hostへの常設、別Writer、独自Registryは採用しない。

**独立受入条件（次の試行、未実行）**：

| ID | 入力／変化 | 期待 |
| --- | --- | --- |
| TS01 | 既存隔離Workspace、一セルの型付きOperation | TEIが解決した唯一のセル範囲と旧byteを照合し、SHO局所候補の変更後指紋がTEI Previewと一致。 |
| TS02 | 同じ行が説明例や別Dataにも存在 | 意味IDとRoleの違いにより対象だけを選ぶ。単純な文字列検索や、前後指紋の一致を理由に選択位置を推測しない。 |
| TS03 | Indexの属性定義範囲のみ、またはPreviewにbyte範囲なし | 表示と型付き候補作成までは可能。局所反映はunsupported。 |
| TS04 | Sourceの移動、旧Model Revision、旧Inspector、編集中のA→B→A | #6201等のTEI現在性とSHOの編集世代を別に照合し、旧候補を拒否。 |
| TS05 | 表示言語・行順・ラベルのみ変更 | 同じ意味ID・操作で候補を作る。原文・Undo履歴・保存値を変えない。 |
| TS06 | Preview不成立・依存Operator変更・Relationの解決失敗 | 診断を表示するが編集候補を正式保存・業務更新へ昇格させない。 |

直近の別レーンでは #1551 の意味型・Codec・OperationからUIを導く設計、#2619 のRelation→標準Query→SmartDBとSQL別名の不整合検出、LANSA設計様式PR #237 と統合管理PR #238 の型・実現方式・独立期待結果の対応を確認した。SHOは意味型に沿った値の入力と表示を担うが、SQL生成やRule評価の正しさを別に実装しない。標準Query・Native SQL・個別コードそれぞれの診断と原文位置はTEIの契約から受け取る。業務データの型付きActionと設計Sourceの変更候補は別経路とする。

SHO PR #54の直前HEAD 18872147では8ワークフローとも失敗のまま。今回の調査はコード・契約の静的照合であり、実Reader、実Host、EV05〜EV07、TS01〜TS06の実行結果は得ていない。TEI側の変更は同担当へ委ねる。CI未解決のためSHOのAdapter変更は増やさず、上記不足契約を明示して検証を進める。

#### C-02d 局所変更の基準版と結果の照合（2026-11-30）

C-02cの不足契約を、TEI #4583で予定する既存Shared Acceptanceの共通化へ引き渡す。新しいEditor専用の意味解析・保存処理は作らない。最初の読取り接続は「同一Workspace・一操作・一ファイル・一セル」に限り、現在の正式SourceをTEIが読んで解決した位置を、同じ原byteに対してSHOが検査する。以下は公開Schemaの確定ではなく、既存契約の適合条件である。

| 照合対象 | 必要な条件 | 不一致時 |
| --- | --- | --- |
| 対象 | Workspace実体・Source Indexの版・相対Source位置・意味ID・操作種別を同一の試行に束縛 | 同じbyte列であっても別Sourceへ流用しない |
| 基準原文 | TEIの変更前指紋、SHOの捕捉済み原byte・編集セッション・編集世代の一致 | 旧候補を拒否。未保存編集を失わせない |
| 局所範囲 | TEIの既存セル解決器が返す半開byte範囲、旧byteと新byte | 不明ならunsupported。属性全体のrangeや検索で代用しない |
| 結果 | 局所変更後の全byte指紋と、TEIが同じ試行のPreviewで計画した変更後指紋の一致（指紋方式も要照合） | バッファへ適用しない |
| 正式反映 | 現在のSourceをTEIの正規Operationで再解決・Review・Grant・明示Accept・結果照会 | 書込み資格や結果が不明なら確定しない |

未保存バッファを含む意味解析には別の入力契約が必要である。現在のReference PreviewはWorkspace上のSourceを基準とするため、SHOが変更した未保存byte列を読んだとはみなせない。まずclean-only接続を検証し、その後はTEIが同じ原文スナップショット・依存閉包を入力にできる既存の隔離／overlay機構を確認する。元Workspaceへの一時保存・無断autosave・古い位置の補正による迂回を避ける。編集・局所候補・正式Source受理を別の操作として保つ。正式受理後の再読込とセルフビルドは #4583 / #2831 の同じ因果連鎖で検収する。

**限定回帰の再検証**：GitHub上の `map.cjs`（a890916a710965792e08e8cd69f3f53e5a68d164）と `plan.cjs`（ce77c823d90f883ceafc15cc137608ec93084b16）を隔離ローカルディレクトリへ転記し、`git hash-object` で両blobの完全一致を確認。Node v22.16.0の `node --test` でET01〜ET07の抽出試験7/7 PASS、fail 0、skip 0。ET06は同じbyte列だけではSource所在を区別できないこと、ET07は説明例の同じ文字列を変更した計画と意図したセル変更の結果指紋が異なることを独立期待と照合する。追加試験はコミット8e329a02。これは純粋関数の限定回帰であり、TEIの実指紋方式・Reader/Source Index・正式受理・DocumentSession・実Hostの統合成功ではない。既存CI全件失敗の原因も確定していない。

#### C-02e CIの実行開始障害と独立したオフライン検証（2026-11-30）

GitHub Actionsの失敗を試験そのものの失敗と区別する。直前のc192a039は8/8 failure、E0-MAPの再実行後ジョブ141483979142 / 141483981171も `steps=null`、`logs_url=null`。公開TEI #6255のHEAD 7b0a2bbaは10/10 success。非公開SHOの実行枠・予算・支払い等の制限は優先確認候補にとどまり、原因未確定。実行SummaryのAnnotationsとBillingを管理者が確認する（[CI調査記録](https://github.com/hat47x/sho-composer/issues/19#issuecomment-7262145799)）。GitHub公式[課金と利用](https://docs.github.com/en/billing/concepts/product-billing/github-actions)、[ワークフローのトラブルシューティング](https://docs.github.com/en/actions/how-tos/troubleshoot-workflows)も参照。費用・Runner・公開範囲・必須検査は勝手に変更しない。

従来のE0-MAP試験はReaderとの独立照合を1件含むため、npm依存未導入だとファイル読み込み段階で全試験が失敗していた。今回E05のraw mappingとReader独立照合E05Rを別のtestに分離し、ReaderのrequireはE05Rに限定した。E05Rの旧期待（2 occurrence、u/v）を残し、既存の通常CIは引き続き全32件を実行する。GitHub Actionsのワークフローは変更しない。

取得済みの完全なチェックアウトとNode 22以上があれば、依存パッケージが取得できない環境でも次を実行できる（npm ciは不要）。

```bash
npm run test:editor-offline
```

選択対象はE01〜E17、EV01〜EV07、ET01〜ET07の31件。E05Rは意図的に対象外。実際のSourceが存在することが前提であり、分離された31件の成功はReader、全suite、実VS Code、TEI接続、GitHub CIの成功を意味しない。新しい試験IDを増やした場合はオフライン選択範囲も見直す。

今回の実測は、修正したテストファイルの構文検査、実テスト名32件の列挙と31件/E05Rの選択、ローカルNode v22.16.0で試験名だけの模擬fixtureを用いた選択条件の確認（31件実行・Reader名の故意失敗fixtureは非実行）に限定。実31件を走らせたわけではない。この実行環境ではGitHub・npm registryを名前解決できず、完全checkoutを取得できなかった。新HEAD f8f375f7も9件すべてfailure。過去の限定7件成功を新HEADの実測に流用しない。

他チャットとの整合：#1551では業務データ・設計情報・UI表示の現在性を分離し、SHO/Studioの編集部品と正式Reader/Source契約を共用する。#3791の増分依存伝播の検討を参照し、表示の切替を原文変更として扱わない。C-02c/dのTEI受渡し条件を維持し、CI障害を理由に意味解析の代替実装を増やさない。

#### C-02f 実Host証跡の欠落を拒否する（2026-11-30）

TEI #1551の[PR #6255](https://github.com/hat47x/tei-platform/pull/6255)で規則回答の識別子集合（欠落・重複・未知ID）を照合する試験を進めていることを他チャットから確認し、SHOの実Host証跡にも同様の欠落検出を適用した。既存E0-Vの `vscode-test.cjs` は `documentDiagnosticCaptureWithMultipleSelections` を記録するが、従来workflowの必須true項目に含めていなかった。

`experiments/e0_editor_map/receipt.cjs` に検査を抽出し、現行証跡22項目の完全な集合、指定VS Code版・probe・Writer、14個の必須true、3個の限定資格false、2個の寿命観測boolean、再利用/破棄の整合を要求する。未知項目の追加は黙って受理せず、この試験限定の証跡契約と独立期待を明示的に更新する。証跡の形式と値の照合は、実Host試行・正式保存・人の承認・IMEの証明そのものではない。

ER01〜ER05を追加し、Node v22.16.0で `node --test receipt.test.cjs` を隔離ローカルディレクトリにて実行、5/5 PASS、fail0/skip0。全項目の個別欠落、未知項目、非boolean、必須true/falseの反転、版・probe・Writer不一致、寿命矛盾を拒否。ローカルの `git hash-object` とGitHubのblob SHAは validator 78520ac68eeef11246fd9887471f882e02eee178 / test b5e709e1dbe9457f4e0b29db838e69d74710cdd1 で一致。実Hostの出力オブジェクトと独立fixtureの22キーの一致も静的に確認した。通常E0-Vの既存mapping試験にこの5件を追加し、実Host実行後に同じvalidatorを使用する。依存不要の単独再実行は `node --test experiments/e0_editor_map/receipt.test.cjs`。オフライン31件のコマンドは変更しない。

従来HEAD 5649c073のActionsは9/9 failure。ローカル環境に完全checkoutなし、GitHub/npm registryのDNS解決不可を再確認。31件の実回帰、実VS Code、TEI Reader接続は未検証。今回の変更は証跡検査を強めるものであり、Actionsの起動障害を解消したものではない。CI条件を緩和せずDraftを維持する。TEI側のSource保存・Preview共用化は #4583 の既存担当へ委ね、別実装を増やさない。

### C-03 執筆Benchmark（基線）

- **目的**：冷起動/復帰、キー入力→表示p50/p95、IME破損・Undo逸脱、スクロール、メモリ/CPU、オフライン、参照クリック後遅延、保存後原byte、二製品文書同等性を**同一マシン・固定テキスト・固定Plugin構成**で測る。目標閾値は基線後にOwner決定（未測定のms値を性能証拠にしない）。
- **Done means**：基線数値と測定条件が文書化される。**数値の目標値を先に決めない。**

### C-04 重い参照の明示Preview

- **目的**：Excel/PDF/Webの **scope・timeout・cache・失敗状態**を明示操作で表示。編集Hot Pathは不変。
- **独立Expected**：ED-03（大Excel1件・Web 100件・画像未取得で文字入力時の外部読取0）、ED-04（offline/timeout時に編集・保存可能）、PV-12（後着Previewを現行Revisionへ昇格しない）。
- **Done means**：Preview失敗が原Markdown保存の失敗と別表示される。

---

## 5. Track D：引用・出典（Owner：[#4](https://github.com/hat47x/sho-composer/issues/4)／MMI/TEI各Owner）

### D-01 MMI `![[...]]` の明示Adapter（任意・MMI Owner）

- **目的**：MMI Notation v1の範囲指定を、**明示acquire**でMMI側の既存Reader/CLIに委譲して解釈する。SHO側に第二Resolverを作らない。
- **独立Expected**：D-01a `![[./data/x.csv#Sheet1|A1:G5?header=first]]` は `unknown-syntax` のまま（Adapter未接続）。D-01b Adapter接続後はMMIが返した実byte/digestを `fetch` に記録。D-01c MMI不在でも通常Markdown編集に影響なし。
- **Done means**：SHO単独（MMI無し）で全文書の編集・保存が継続することをD-01aで維持。

### D-02 Review現在性の運用

- **目的**：`current`/`stale`/`withdrawn` の業務条件（誰が・何を以て・いつ失効するか）を決める。
- **独立Expected**：R07（stale化・withdrawn sticky）は実装済み。運用条件はOwner判断。
- **Done means**：条件が文書化され、Registerの `basis`  field の運用規則になる。

---

## 6. Track E：外部連携（Owner：各製品。G2/G3完了を待つ）

- **E-01 TEI Studio二Consumer（G4 C0）**：同じraw/Parser/Profileの独立read-only受領。Plugin OFFを既定とする。
- **E-02 SUI→SHO実Producer H1（非Skip）**：同一Attemptで実File一往復。
- **E-03 OKF K2共通Plugin二Consumer**：Required集合と実受領の照合。
- **E-04 外部AI/Skill**：H2 Tool-onlyとH3 Skillの実ロード・実Tool呼出し比較。**生データ送信は許可・開示・Recipient Grantが揃うまで停止。**
- これらは**G2-W2/G3の完了条件に含めない**。Reader/EditorのHot Pathに必須依存させない。

---

## 7. 全体の「完了」定義と停止線

### G2（Writer）の完了＝

1. A-01〜A-05が両OSCIでsuccess。
2. no-op Save の物理write 0、局所Patchの非対象byte不変、外部同時変更の上書き0、別Process再Openの一致、保存失敗の要照合が**すべて独立Expectedとして残っている**。
3. Occurrence/Document Identityの方針がADRとして決まっている（A-04）。

### G3（Storage）の完了＝

1. B-01〜B-03が両OSCIでsuccess。
2. 版/fence/CAS・原子的公開・クラッシュRecovery・Vault同期の**保証できる部分とできない部分**がReceiptと文書の両方に残っている。

### 常に守る停止線（全トラック共通）

- **原文を勝手に整形・補完・正規化・再生成しない。** Save≠Format。
- **推測で上書きしない。** 版・identity・rootが不明なら `unknown`／`indeterminate` を返す。
- **A→B→A・同bytes別所在で旧Review・出典資格・Review適用を自動復権しない。**
- **局所試験の成功を製品受入・Owner受理・完成へ昇格しない。** CI成功は「そのcommitの試験が再現された」ことのみ。
- **新しい共通Host/Registry/第二正本/万能CST/恒久Schemaを先行導入しない。** 必要な実契約が測定されてから決める。
- **非公開path/count/添付byteをエラー・ログ・外部出力へ漏らさない。**

## 8. 最初の3手（次実装者が最初にやること）

1. **A-01**（Root/Grant/realpath）— 他のWriterチケットの前提。目安：`src/g2-document.cjs` のpreflight拡張＋新規4テスト。
2. **A-02**（Recovery操作）— D06–D08で生まれた部分候補を放置しないために必要。
3. **A-03**（相対リンク影響Preflight）— Draft #28の製品移植。A-01のroot判定を再利用できる。

B/C/DはA-01の認可モデルに依存するため、A-01のADR（認可の型）を先に固めること。
