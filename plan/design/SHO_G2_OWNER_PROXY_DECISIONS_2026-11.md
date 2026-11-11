# SHO G2-W2 未決事項の Owner 代理判断（2026-11-11）

**Owner代理判断。Owner本人の受領ではない。** Ownerから「オーナー判断待ちは代行判断してください」の指示を受け、[#4](https://github.com/hat47x/sho-composer/issues/4)／[#19](https://github.com/hat47x/sho-composer/issues/19)／[#20](https://github.com/hat47x/sho-composer/issues/20)／[#1](https://github.com/hat47x/sho-composer/issues/1) に投稿した判断依頼のうち、**測定や他Ownerの契約が無くても決められる5件**を代行決定した。各判断に「根拠」「撤回条件」「実装したもの」を書く。判断を実装の完了と混同しない。

## 判断1：A-01 root未指定時の既定 → **任意（Grant無し＝従来動作）＋ strict mode を別途提供**

- **決定**：Grantは**既定では任意**。`--root`／`authorizedRoot` を渡した場合のみ認可が有効になり、渡さない場合は従来動作のままだが**全Receiptに `authorizedRootProvided: false` と `authorizationRequired: false` を明示**する。固い保証が必要な呼出し側は `--require-root`／`requireAuthorizedRoot: true` を指定し、root未指定なら **open時に `authorization-missing`** で拒否する。
- **根拠**：(i) SHO の第1優先は「TEI/Plugin無しでも単独で成立する軽量執筆」（[#19](https://github.com/hat47x/sho-composer/issues/19) ED-01）。既定でroot必須にすると一文書フローと既存の D01–D20 受入setが壊れ、Ownerが未受領の挙動変更になる。(ii) 一方で「許可Root」は [W2-N](https://github.com/hat47x/sho-composer/issues/4) の設計要件なので、**欲しい側が明示できる口**は残す必要がある。(iii) 「未指定＝黙って通す」は危ないので、Receiptが毎回そう言う。
- **実装したもの**：`openDocument({ requireAuthorizedRoot })`、`sho-edit open/replace/noop/draft --require-root`、`coverage.authorizationRequired`、A-01j〜j3／C22〜C24。
- **撤回条件**：Ownerが「既定でroot必須」を指示した場合。その時は `requireAuthorizedRoot` の既定を `true` にし、D01–D20 に root を足す別PRで扱う（**このPRの範囲外**）。

## 判断2：A-04 Occurrence/Document Identity → **案(b)「IDを持たずspanを都度解決」を採択**

- **決定**：永続Occurrence ID・Document ID は**発行しない**。Occurrence は「現在のbytes＋選択span＋観測時刻」の組として都度生成し、Review はその組に紐づく。MOVE/COPY や外部Editor往復で組が変われば関係は切れ、**「前回と同じ出現か」は判定しない**。
- **根拠**：IDを発行すると「不明」を「既知」に見せ、別出現へのReview適用・別文書への出典引継ぎを招く。(a) content-addressed は同一内容の別文書を同一視しA→B→Aで履歴を偽装する、(c) は実Storage契約が今存在しない。
- **実装したもの**：**コード変更なし**（採択事項が「実装しない」こと）。[ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md](ADR_SHO_OCCURRENCE_DOCUMENT_IDENTITY_2026-11.md) を「Owner代理判断として採択」に更新。
- **撤回条件**：利用者が「前回レビューした出現を追跡したい」と明確に要求し、誤継承を防ぐ設計が独立Expectedで示された場合。

## 判断3：部分候補の命名/寿命 → **現状維持（`<doc>.sho-tmp-<pid>-<n>` をdocumentと同じdirectoryに置く）**

- **決定**：`.sho/` サブdirectoryへの移動は**しない**。
- **根拠**：(i) 候補は最終的に `rename` でdocument pathに publish するため、**同一filesystem・同一directory** に置く必要がある（`.sho/` でも同一FSではあるが、mkdir という新しい副作用と失敗モードが増える）。(ii) 同期Vault（[#20](https://github.com/hat47x/sho-composer/issues/20)）では `.sho/` が余計な同期単位を作る。(iii) 発見性は「Receiptの `candidatePath` を人間が `sho-edit recover` に渡す」明示フローで賄えて、一覧を自動生成する口は今のところ不要。
- **実装したもの**：**変更なし**（現状維持の決定）。A-02 の inspect/adopt/discard がそのまま候補の寿命を担う。
- **撤回条件**：候補が多数残って一覧が必要になった、またはVault同期で `.sho-tmp-*` が実害を出した場合。

## 判断4：B-01 合成版tokenの扱い → **許容する。ただし `revision: 'unknown'` と `composite-observation-not-a-fence` を常に付与**

- **決定**：ローカルFS実装（mtime＋digest＋観測identity）をそのまま許容し、Receiptは毎回 `revision: 'unknown'`・`coverage.compositeTokenIsAFence: false`・`atomicCompareAndSwap: false` を付ける。実Storageが版を供給できる環境では `observeRevision` を置換する（**このmoduleを拡張しない**）。
- **根拠**：tokenが無いと「変わった」と「不明」を区別できず、どちらも書かないかどちらも書くかになってしまう。合成tokenは3状態の判別を可能にし、**fenceではないことをReceiptが常に言う**ので誤解の入る余地が小さい。
- **実装したもの**：**変更なし**（B-01 は既にこの方針で実装済み）。決定を文書化した。
- **撤回条件**：実Storageの version fence が供給された時（その時に初めて `composite-observation-not-a-fence` を外す）。

## 判断5：autosave方針 → **案(a)「autosave無し・復帰なし」を維持。明示の別Draftを逃げ道にする**

- **決定**：未保存bufferはclose/クラッシュで失われる（`close()` のnoteに明記済み）。自動保存は行わない。保存したい場合は `sho-edit draft --out` の**明示操作**を使う。
- **根拠**：(i) autosave は「明示操作なしに著者のraw bytesをdiskに書く」行為で、SHOの「明示操作なしに書かない」原則と衝突する。(ii) 自動保存の失敗（disk full・Vault競合）を保存失敗と誤認させると、[#4](https://github.com/hat47x/sho-composer/issues/4) の「保存失敗は要照合」の区別が壊れる。(iii) 逃げ道は既に存在する。
- **実装したもの**：**変更なし**（現状維持の決定）。
- **撤回条件**：利用者が「クラッシュで原稿が消えた」を実際に経験し、かつ自動保存の失敗を保存失敗と区別できる設計が示された場合。

## 判断しないこと（測定または他Ownerの契約が先に必要）

| 項目 | なぜ今決めないか | 代わりに定めたこと |
| --- | --- | --- |
| **Editor技術選定**（CodeMirror 6／ProseMirror系／他） | 日本語IME・Undo逸脱・選択→byte span・長文スクロールを**測る前**に選ぶと、未測定の選好を性能証拠に見せてしまう（[#19](https://github.com/hat47x/sho-composer/issues/19) の原則） | **判断手順**：同一Fixture（日本語IME・Undo・長文・混在EOL・BOM）でA/Bし、(1) キー入力→表示p50/p95、(2) IME破損・Undo逸脱、(3) 選択→raw byte spanの一致率、(4) 起動/復帰時間・メモリ、(5) 外部参照負荷下の入力遅延、を記録してから選定。Obsidian Plugin API互換は宣言しない |
| **執筆Benchmarkの目標閾値** | 基線が無い。未測定のms値を目標にすると主張の根拠がなくなる | **測定項目**は確定（冷起動/復帰、入力p50/p95、IME破損、Undo逸脱、スクロール、メモリ/CPU、オフライン、参照クリック後遅延、保存後原byte、二製品文書同等性）。**閾値は基線取得後にOwner決定** |
| **Vault/Cloud同期の単位**（Document単位/File単位）とOKF Concept粒度の関係 | [#20](https://github.com/hat47x/sho-composer/issues/20) と [#18](https://github.com/hat47x/sho-composer/issues/18) の共同事項で、B-03が未着手 | B-03（PV-01〜PV-11）の着手時に、同期単位の選択肢を実測してから判断 |

## 状態

- 実装したのは**判断1のみ**（strict mode）。判断2〜5は「現状維持」または「実装しない」の決定。
- 全て **Owner代理判断**であり、Owner本人の受領はまだ。実装完了・製品受入・Owner受理とは**混同しない**。
- TEI/AI/OKF/SUI連携は完成条件に含めていない。
