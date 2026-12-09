# SHO で設計情報から文書を作り、直す — 一続きの手順

この手順は、TEI の設計情報から文書を受け取り、SHO で直し、保存し、TEI に戻して
確認するまでを、**一続きで**行う。各コマンドは独立して動くが、利用者が困るのは
「次に何を打つか」であり、この文書はそこだけを扱う。機能の説明は
[README](../README.md) にある。

## 前提

- Node.js 22 以上、`sho-composer` の checkout
- 生成を使う場合のみ: TEI の checkout と、そこでビルドした `tei` CLI
- 以下の例の `$TEI` は TEI の checkout の絶対パス

作業用のディレクトリを一つ作り、その中で行う。SHO のコマンドは
`node bin/...` で呼ぶ。

```powershell
$work = Join-Path $env:TEMP ("sho-walk-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
```

## 0. どの文書を扱うかを決める

二つの入口がある。**どちらも同じ保存の仕組みを使う**ので、以下の中間段階は共通である。

| 入口 | 使うコマンド | いつ使うか |
| --- | --- | --- |
| TEI の設計情報から作る | `node bin/sho-doc.cjs open <draft.json> <doc.md>` | モデルから文書を起こす |
| 既にある Markdown を開く | `node bin/sho-edit.cjs open <doc.md>` | 手元の原稿を直す |

TEI から作る場合、draft は TEI が作る。

```powershell
& "$TEI\tei.exe" model document-draft -workspace "$TEI\reference\workspace" `
  -document-kind element-explanation `
  -subject-kind semantic-data -subject-id sales.order > "$work\draft.json"
node bin/sho-doc.cjs open "$work\draft.json" "$work\doc.md"
```

`open` は既存ファイルを上書きしない。`status: "created"` が出れば成功である。

## 1. 文書のどこに何があるかを見る

```powershell
node bin/sho-edit.cjs regions "$work\doc.md"
```

返る `regions` は、フェンス・印付き表・数式ブロックなどの**位置**である。
`unmapped` があれば、`tei:` 印はあるが表にならなかった箇所である。`reason` と
`declaration` を読み、著者が直す。

## 2. 表示を決める（原文は変えない）

```powershell
node bin/sho-edit.cjs display "$work\doc.md" --language ja --order source
```

表示言語と並び順を変えても、原文・Undo 履歴・保存値は変わらない。未知の言語や
順序は**拒否**される（既定へ落ちない）。

## 3. 直す場所を特定する

**入口によって key の種類が違う。** ここを取り違えると `unknown-key` で止まる。

| 入口 | 使える key | 例 |
| --- | --- | --- |
| TEI の draft から作った | `occurrence:<id>`（生成ブロック）と `region:<n>` | `occurrence:occ-1` |
| 手元の Markdown を開いた | `region:<n>` のみ（生成ブロックが無いので `items` は空） | `region:1` |

どちらも `display` の出力から取る。`items` が空なら `regions[].key` を使う。

```powershell
node bin/sho-edit.cjs display "$work\doc.md" --language ja
node bin/sho-edit.cjs locate "$work\doc.md" --key "region:1" --expect-sha <sha>
node bin/sho-edit.cjs resolve "$work\doc.md" --key "region:1" --expect-sha <sha>
```

`--expect-sha` には手順 1 か `display` の `source.sha256` を渡す（`sha256:` の有無は
どちらでもよい）。

`locate` は byte 範囲を、`resolve` は範囲に加えて**著者領域か生成領域か**を返す。
生成領域なら `editClassification` が `authorEditedGeneratedBlock` になり、
保存後に再確認が要る。手元の Markdown には生成領域が無いので、常に `author-area`
になる。

## 4. 直す

二通りある。**中身の種類で選ぶ**。

| 直すもの | コマンド |
| --- | --- |
| 本文・図表・DSL・数式・構造化データ | `regions` の `ordinal` を選び、`apply-key` |
| TEI が解決したセルの値 | `apply-cell`（受理済み `*.tei.md` のみ） |

```powershell
# 本文の一部を置き換える（旧い文字列を新しい文字列へ）
node bin/sho-edit.cjs replace "$work\doc.md" --old "旧い" --new "新しい"

# 生成されたブロックの中を直す場合は、範囲と置換後を用意して適用する
node bin/sho-edit.cjs apply-key "$work\doc.md" --key "occurrence:occ-1" `
  --expect-sha <sha> --old-file old.bin --new-file new.bin --save
```

`--save` を**忘れると何も保存されない**。その場合の終了コードは 4 で、
`outcome: "preview-not-saved"` が返る。成功と同じ 0 ではない。

## 5. 保存を確かめる

```powershell
node bin/sho-doc.cjs resume "$work\doc.md"
```

読むべき欄は三つである。

- `occurrences[].status` — 生成ブロックが `intact` か、著者が触ったか
- `authorEditedGeneratedBlocks` — 著者が触った生成ブロックの id
- `unmapped` — 読めなかった `tei:` 印。空でなければ、その文書は完全には読めていない

**出所も読める。** `occurrences[].rule` はそのブロックを作った規則、`occurrences[].subjectRefs`
はそれが何について書かれたかである。空文字・空配列は「記録が無い」であって、既定値では
ない。表示側も同じ情報を持つ（`display` の `items[].rule`・`items[].subjectRefs`）。

**固定納品版は `header.frozen` で分かる。** `tei model document-draft -frozen` で作った
Draft は、読出した時点の `modelRevision` に固定される。`header.frozen` が `true` なら
`header.frozenRevision` がその固定先であり、モデルが動いていれば `reconcile` が `stale`
として失効を報告する。**SHO は pin を保持して報告するだけで、有効性は判定しない。**

`frozen: true` で `frozenRevision` が無い Draft は**開けない**（`invalid-draft`）。
pin に失効条件が無い状態を受け入れないためである。

`status: "read"` は**マーカー文法が読めた**ことしか言わない。`unmapped` が空で
あることを併せて確かめる。

## 6. TEI に戻す

```powershell
& "$TEI\tei.exe" model document-reconcile -workspace "$TEI\reference\workspace" -draft "$work\draft.json"
```

`modelReference.status` が `current` なら、モデルは変わっていない。
`needsReconfirmation` が空でなければ、その occurrence を人が見る。**この比較は
読み取り専用**であり、`current` は TEI が文書を受理したことを意味しない。

## 7. 失敗したとき

**拒否の receipt には必ず `nextStep` が入っている。** 終了コードは「どの種類の問題か」
しか言わないので、次に何を打つかはそこを読む。主なものを挙げる。

| 終了 | `refusal.code` の例 | 読むべきこと |
| --- | --- | --- |
| 2 | `unknown-key` | key がこの文書のものではない。`display` で一覧を出す |
| 3 | `stale-projection` | 文書が変わった。`--expect-sha` を取り直す |
| 4 | `marker-grammar-broken` | 生成ブロックの境界を壊す。末尾の改行を保つ |
| 4 | `diverges-from-tei-plan` | TEI の計画と違う。意図しているなら `--allow-divergence` |

### セル編集（`bind-cell` / `cell-plan`）の拒否

この経路の拒否は**すべて終了 4**（reconcile）である。どの場合も**原文は変わらない**。
以下は `src/tei-cell-binding.cjs` が raised する code を全部挙げたもので、
RB10 が「binder が raise する code は全部ここに載せる」「全部 nextStep を持つ」を
検査する。

| `refusal.code` | 読むべきこと |
| --- | --- |
| `conflicting-receipt` | 同じ項目に2つの値。綴りを1つに、入れ子の plan と外側を一致させる |
| `invalid-receipt` | path・attribute・両 fingerprint・byte range が足りない |
| `invalid-input` | Source の byte が渡されていない |
| `stale-source` | 別 byte に対して計算された receipt。TEI の planner を再実行する |
| `range-outside-source` | range が Source の外にある。planner を再実行する |
| `fragment-mismatch` | その場所の byte が違う。range を取り直す |
| `region-map-unsupported` | この文書には構造がない。印付き表か確かめる |
| `empty-cell-range` | 空のセル。どの表かは推測しない |
| `range-not-in-a-region` | どの構造の中にもない。`regions` で位置を確かめる |
| `range-spans-regions` | 複数の構造にまたがる。1つの構造に絞る |
| `range-not-in-a-marked-table` | 印付き表ではない |
| `no-tei-decision-cell-planner` | TEI に決定セルの planner が無い。無いものは結べない |
| `declaration-mark-malformed` | 印の形が違う。先に直す |
| `mark-is-not-a-data-table` | 印が別のものを宣言している。Data 表を選ぶ |
| `declaration-identity-mismatch` | receipt が別の Data を名乗っている |

`range-spans-regions`（セル編集）と `region-spans-generated-boundary`（表示経路）は
**別の code** である。混同しないこと。

### この手順の外の拒否

repository 全体には **150 を超える typed code** がある。この手順は主経路だけを
挙げており、全部は載せない。**どんな code でも `nextStep` を読むのが原則**で、
それは code ごとに次に打つべきことを言う。

RB02 が「手順の中で踏む拒否は nextStep を名指す」を、RB10 が「binder が raise する
code は全部 nextStep を持つ」を検査する。**この手順に載っていない code を見たら、
まず `nextStep` を読み、そのうえでこの手順の該当節に戻る**のが順序である。

以下は、この手順の主経路の外で踏みやすいもの：

| `refusal.code` | 読むべきこと |
| --- | --- |
| `edit-already-applied` | 置換後の text が既にその場所にある。もう1回編集すると増える |
| `ambiguous-key` | 同一 occurrence id が2つ。id を一意にする |
| `selection-splits-code-point` | 選択の端が UTF-8 の文字境界を割る。span を文字境界に合わせる |
| `stale-candidate` | 候補が作られた後で文書が動いた。選択を作り直す |
| `receipt-path-mismatch` | receipt が**別の実在ファイル**を名指している。この文書に対して planner を再実行する |

いずれの場合も**原文は変わらない**。`nextStep` は助言であり、同じ編集が通るように
なるわけではない。

保存が `needs-reconciliation` で終わった場合、部分的な候補が残っている。
receipt の `save.recovery.candidatePath` がその場所である。

```powershell
node bin/sho-edit.cjs recover "<candidatePath>" --target "$work\doc.md" --adopt-as "$work\recovered.md"
```

採用は**新しいファイルを作る**。元の文書は上書きされない。

### 障害注入（試験専用）

この手順の失敗経路は `test/helpers/cli-io-hook.cjs` で注入できる。
`node --require` で先行読込し、`SHO_TEST_HOOK` で種別を、`SHO_TEST_TARGET` で
対象文書を指定する。

| `SHO_TEST_HOOK` | 注入される障害 |
| --- | --- |
| `conflict-content` | open と保存の間に外部エディターが文書を書き換える |
| `conflict-identity` | 同じ byte の別ファイルに path が付け替わる |
| `partial-write` | 候補の書込が数バイト後に失敗する（EIO） |
| `rename-fail` | 公開の rename が失敗する（EACCES） |
| `receipt-partial-write` | 受領書の書込が3バイト書いた後 ENOSPC で失敗する |
| `receipt-readback-fail` | 受領書の readback が EACCES で失敗する |

**注入は試験だけのためのもの**。製品コードに test hook を足さずに済ませるため、
`node:fs` モジュール自体を先行読込で差し替える。本番では決して読込まない。

## この手順が保証しないこと

- 保存の成功は、TEI がその内容を受理したことではない
- `reconcile` の `current` は、Owner の意味受理ではない
- 図表は描画されず、数式は組版されない
- セルの編集は、TEI が解決した範囲に対してのみ行える
- 同じ内容の別ファイルや A→B→A の書き換えは検出できない