# SUI → SHO：実Producerが作った同一ファイルを実Readerで読む限定試験

> **候補・明示的なローカル試験（未実行）**。この手順は、二つのリポジトリを同一端末に checkout し、合成データだけを一つの一時ファイルで渡す。外部公開、Host Grant、SHO Writer、元資料Reader、OKF Concept/SEI意味受理は一切行わない。

## 目的と既存の証拠

- SUI Producer：`context_projection_markdown_handoff.test.ts` が本番 `buildContextProjection`→`renderReadOnlyMarkdownDraft` から354 UTF-8 bytesと独立Expected SHA-256 `7fd6fde2fbc4d9beaf9de14e8b8f4f5d70003cd2129f1502cdd7c73f50c171cd` を得る（SUI #3397）。
- SHO Consumer：本リポジトリ `test/g1b-reader.test.cjs` が元とは別の固定合成Fixtureを `inspectRaw` で解析。OS別CIで `.gitattributes text eol=lf` の不足を判別して赤→緑を確認済み（SHO #21）。
- **今回増やす証拠**：SUIテストが**実際にディスクへ書いた同一ファイル**を、SHO実CLI `bin/sho-inspect.cjs inspect`が開いて返す結果とディスク非変更を確認する。既存の2リポジトリ別Fixture比較とは区別する。

## 明示的な操作

依存関係を両リポジトリで各自のlockfileから導入済みであること。以下の`<SUI_CHECKOUT>`と`<SHO_CHECKOUT>`は**実際の絶対パス**に置き換える（repoやOutputを推測しない）。

### Linux/macOS（シェル）

```sh
set -eu
case_dir="$(mktemp -d)"
producer_file="$case_dir/sui-p0.md"
(cd '<SUI_CHECKOUT>/03_Implement/frontend' && \
  SUI_SHO_P0_OUTPUT="$producer_file" npm test -- src/export/context_projection_markdown_handoff.test.ts)
(cd '<SHO_CHECKOUT>' && \
  SHO_SUI_P0_INPUT="$producer_file" npm test)
# 確認後、合成ファイルのみを手動で削除すること。資格判定までは保存してよい。
```

### Windows（PowerShell）

```powershell
$caseDir = Join-Path $env:TEMP ("sui-sho-p0-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $caseDir | Out-Null
$file = Join-Path $caseDir 'sui-p0.md'
$env:SUI_SHO_P0_OUTPUT = $file
Push-Location '<SUI_CHECKOUT>\03_Implement\frontend'
try { npm test -- src/export/context_projection_markdown_handoff.test.ts } finally { Pop-Location; Remove-Item Env:SUI_SHO_P0_OUTPUT }
$env:SHO_SUI_P0_INPUT = $file
Push-Location '<SHO_CHECKOUT>'
try { npm test } finally { Pop-Location; Remove-Item Env:SHO_SUI_P0_INPUT }
# 削除は証拠観測後に明示的に行う。
```

## 検証項目と失敗の意味

| 段階 | 実際に確かめること | 不足・拒否 |
| --- | --- | --- |
| SUI Generator | 合成5Card/2Island/2Edge・公開2Card → 同じ354-byte/SHA; `SUI_SHO_P0_OUTPUT`があるときに限り**新規ファイルだけをwxで作成**; 同じbytesを再読取 | Path未指定なら書かない。相対Path、既存ファイル、権限不足はエラー（元ファイルを上書きしない） |
| SHO Consumer | `SHO_SUI_P0_INPUT`があれば、File size 354/事前SHA、実CLI終了コード0、actual Parser 14.3.3、SHA/Raw Byte、Scoped link0、Coverage incomplete、外部取得/Writerなし、mtime不変 | Path未指定は**テストSkip（未実行）**。異なるサイズ/Hash、CLI失敗・mtime変更はFail |
| OS/File変換 | SourceファイルのRaw bytesと取得時点をピン留め。本文をCRLFに自動正規化しない | LF→CRLFは見た目が同じでも**byte witnessを失う**。Git test Fixture限定LF指定と混同しない |
| Meaning/Authority | 元SUI hidden情報/Origin Sourceを補完しない。SHO link0をOriginal Source0やSEI Decisionへ昇格させない | 欠落したSource/Island/Edge/非公開/Review、Product識別と現在Grantは別の実証を要する |

## 試験記録（受入時に必ず埋める）

`SUI HEAD` / `SHO HEAD` / Node版 / OS / `npm test` Test IDと実結果 / Producer output pathとRaw SHA/Size / SHO CLIが実読取したPath・SHA・Parser exact version・Coverage / 初回失敗と修正差分 / Source read status（未取得） / 再配布（なし） / Consumer readback（済/未） / Writer（未実行） / 独立Expected／実行した試験条件 / 最終Owner判断（未受理）を**別欄**で記録。

※ テストコードの環境変数を与えない通常CIでは、SHOのopt-in同一ファイルケースは**skip**であり、固定Fixture試験のPASSをlive handoffのPASSに数えない。相互に正本を作らず、SUIは出力可能な範囲、SHOは実Readの事実を所有する。
