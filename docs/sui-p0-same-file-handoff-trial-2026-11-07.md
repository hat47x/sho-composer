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

---
<!-- 20261107-sho-one-command-handoff-runner -->
## 一回の操作で実行する場合（2026-11-07 追補）

通常の手動2コマンドは残す。**両リポジトリのCheckoutを用意した端末**では、SHO Repoの試験専用Runnerを使うと、SUI実Generator→一つの一時ファイル→SHOの実Readerテスト/実CLIまで順番に実行できる。Node22・両Checkoutでnpm ciを済ませ、SUI Frontendの**絶対Pathを明示**する（SHO RootはRunner自身の親ディレクトリ）。

```sh
cd '<SHO_CHECKOUT>'
node scripts/sui-sho-onefile-p0.cjs --sui-frontend '<ABSOLUTE_SUI_CHECKOUT>/03_Implement/frontend'
```

試験用RunnerはSUI既存Vitestの合成Markdown生成テストを実環境変数付きで実行し、**新規のPrivate一時ファイル354バイト**を作る。SUI/SHO双方の実Git HEADとtracked Worktree cleanを確認、独立Expected SHAと実バイトを照合後、SHOの既存Node test suiteを**同一入力Path指定で実行**（**対象のopt-inケースを名前指定して1 PASS、対象ケースは非Skip**。通常CIの他のReaderテスト数とは分母を分ける）。さらに実`bin/sho-inspect.cjs`を同じPathで起動して、実ParserのSHA/byteLength/revision/Link count/coverageとファイル不変を再確認する。

成功時のみ**JSONの限定Receipt**を標準出力し、生成した一時ファイルは成功・失敗とも消去する。引数省略/相対Pathでは実行しない。SUIのVitest依存がない場合も失敗とし、存在しない証拠や静的Fixtureの内容で補わない。

**受領のClaim上限**：これはローカルの合成**一ファイル実Read**を検証するための試験で、SUI本番UI/外部APIの保存・ネットワーク転送やSHO Writer、Original Source、OKF/SEI Meaning受理ではない。Receiptは `originalSourcesRead=false`、`sourceRevision=unknown`、`currentHostGrantVerified=false`、`seiDecisionAccepted=false`を保持する。元SUIの公開Projectionが非単射なので、Card.source・Island/Edge・Holdは復元不能のまま。`actualInputPath`は実行中の一時ファイルの**歴史的観測位置**で、終了後の永続Fileではない。

**CIの証拠階層**：SHO PR #21の通常CIではSUI Checkoutの絶対Pathを与えないため、Runnerの構文/引数ガードと既存SHO固定Fixtureのみ走り、One-file本体は依然**NOT RUN**。ローカル実試験での**対象の実CLIケース1/1 PASS・非Skip**と両HEAD/Raw Receiptが揃って初めて限定PASS。外部Harnessへの再配布権限やOS/Host隔離は独立の試験とする。


---
<!-- 20261107-sho-onefile-producer-identity-gate -->
## 実Producerの入力同一性を固定するP0負例

同じ一時Fileの354 bytes/SHAが合っても、**実際にどのSUIコードが生成したか**は別。従前Runnerは与えられた絶対PathのGit HEADを記録するだけだったため、合成の偽Vitestと偽Git Checkoutでも同じ本文が書ければ実SUI Producerの資格を誤認するリスクがあった。

- P0ではレビュー対象のSUI Draft #3397 HEAD 0bc63b944c6f18e0fc8693bd05092ad031997c11を**試験用固定入力**とする。RunnerはSUIの**Git root全体**のtracked cleanliness、root/03_Implement/frontendの実解決先、完全一致HEADをProducer起動**前に**確認する。新しいHEADを試す場合はPR/独立Expectedを照合してから固定値を更新し、暗黙にlatestへ追随しない。
- SHO testでは独立に合成Git repoと偽Vitestを作り、--sui-frontendへ渡す。**偽Producerを実行する前に拒否する**ことと標準出力に成功Receiptが出ないことを期待する。これは偽Checkout負例であり、元SUIのレビュー/Sourceの真正性を検査する試験ではない。
- 通常CIのRunner構文・偽Checkout拒否の成功は、**SUI本物のCheckoutと同じ1Fileを共有した成功ではない**。最終P0は上記の正しいSUI HEADでSUI_SHO_P0_OUTPUT→実File→SHO_SUI_P0_INPUT→実CLIを同一試行で実行し、対象opt-in Caseの非SKIP PASS・Raw byte/hash・Git HEAD・Actual Pathを結び付けること。
- 同一Git HEADであってもnode_modules実バイト/署名、Git remote信頼、許可されたSource/二次開示、OS隔離、Path TOCTOU、Doc Owner Accepted Meaning、SHO Writerを証明しない。以上は別資格とする。Host/Authority/Registryを新設しない。

EXPECTED_SUI_HEADは**試験専用Pin**であって、SUI一般Plugin ABIや運用の最新版制約ではない。Fixture一致をProducer実起動と取り違えないための一因子負例として維持する。
