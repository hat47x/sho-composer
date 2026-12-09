# SHO で設計情報から文書を作り、直す — 一続きの手順

このファイルはエクスポーターの試験入力である。実リポジトリの手順書
`docs/sho-authoring-walkthrough-2026-12.md` の**コマンド行だけ**を写し、
前書き・説明文は再現しない。`test/runbook.test.cjs` が実行する手順そのものは
実リポジトリの手順書が正本であり、この写しは実行しない。

## 前提

```powershell
$work = Join-Path $env:TEMP ("sho-walk-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
```

## 0. どの文書を扱うかを決める

```powershell
& "$TEI\tei.exe" model document-draft -workspace "$TEI\reference\workspace" `
  -document-kind element-explanation `
  -subject-kind semantic-data -subject-id sales.order > "$work\draft.json"
node bin/sho-doc.cjs open "$work\draft.json" "$work\doc.md"
```

## 1. 文書のどこに何があるかを見る

```powershell
node bin/sho-edit.cjs regions "$work\doc.md"
```

## 2. 表示を決める（原文は変えない）

```powershell
node bin/sho-edit.cjs display "$work\doc.md" --language ja --order source
```

## 3. 直す場所を特定する

```powershell
node bin/sho-edit.cjs display "$work\doc.md" --language ja
node bin/sho-edit.cjs locate "$work\doc.md" --key "region:1" --expect-sha <sha>
node bin/sho-edit.cjs resolve "$work\doc.md" --key "region:1" --expect-sha <sha>
```

## 4. 直す

```powershell
node bin/sho-edit.cjs replace "$work\doc.md" --old "旧い" --new "新しい"
node bin/sho-edit.cjs apply-key "$work\doc.md" --key "occurrence:occ-1" `
  --old "旧い" --new "新しい"
```

## 5. 保存を確かめる

```powershell
node bin/sho-doc.cjs resume "$work\doc.md"
```

## 6. TEI に戻す

```powershell
& "$TEI\tei.exe" model document-reconcile -workspace "$TEI\reference\workspace" -draft "$work\draft.json"
```

## 7. 失敗したとき

```powershell
node bin/sho-edit.cjs recover "<candidatePath>" --target "$work\doc.md" --adopt-as "$work\recovered.md"
```

## この手順が保証しないこと

文だけの節であり、コマンドを一つも持たない。この節はエクスポートされない。
