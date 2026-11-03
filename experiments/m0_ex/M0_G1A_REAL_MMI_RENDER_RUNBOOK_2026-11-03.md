# M0-G1a：実MMIのHTML Render経路を確認するCLI試験票

**実装段階：Draft / Test-only。** このRunnerはSHO製品CLI、MMI Parserの再実装、正式Adapterではない。

## 起点と区別

- [SHO Draft #12](https://github.com/hat47x/sho-composer/pull/12)のRI-L0-01/02.mdを入力正本として用いる。L0-01はリンク出現5件・候補URL4件、L0-02はMarkdown Link token 2件と、HTMLを有効にした表示時のanchor 3件を分ける。
- [SHO Draft #13](https://github.com/hat47x/sho-composer/pull/13)の独立Python/Node 38-check CIはG0の限定証拠。MMI実Plugin・SHO実Consumerの観測ではない。
- [MMI main afb1cdbd](https://github.com/hat47x/markdown-matrix-injector/blob/afb1cdbd32af9b162399430496dc37e5ae013aed/03_Implement/src/cli/render.ts)のHTML経路はMarkdownIt({html:true})に独自PluginとdocumentExportを付けており、独立Parserと同一契約ではない。MMI Draft #760のT15はExcel whole-file embedの別Grammarの実Application試験であり、本HTML経路のPASSではない。

## 実行

MMIの実Repoを指定した固定commitへcheckoutし、03_Implementでnpm ciを行った検証環境で、SHO repository rootから実行する。実行環境のNode版、MMI checkout SHAとlockfile digestを別途保存する。

```sh
node experiments/m0_ex/g1_mmi_render_probe.cjs \
  --cwd /absolute/path/to/markdown-matrix-injector/03_Implement \
  --identity afb1cdbd32af9b162399430496dc37e5ae013aed \
  -- node --import tsx src/cli/bootstrap.ts
```

実行時、Runnerは固定Markdown二文書を新規一時Workspaceにコピーし、MMIの実CLIへrender <fixture> --to html --root <temporary-workspace>を一文書ずつ渡す。MMIが返すHTML stdoutから例示ドメインのhref順序を独立期待値と比較し、コピーしたMarkdownのraw byteが変わっていないか、Workspaceに余分なファイルが残ったか、child processの終了状態を記録する。

**--identityは呼出側の自己申告であり、Runnerが実行器SHAや内部読み取りbyteを確認したことにはならない。** path/cwd/root、node_modules/Plugin/Renderer設定、実出力HTML digestを保存し、製品Ownerによる資格確認は別に実施する。

## CIの意味

```sh
node experiments/m0_ex/g1_mmi_render_probe.cjs --self-test
```

これはRunnerの呼び出し手順について、**偽のMMI**を使い、正常返却、href欠落、子プロセス失敗、Markdown改変検出の4ケースを検査する。実MMI本体は一切実行しない。緑CIを「G1実MMI連携が成功」と呼ばない。

## 未証明の境界

HTMLのanchor集合から言えるのはRendererに出た限定出力まで。実MMIが解析したraw byteのE2束縛、Browser DOM、OS Network/child-process egress、原典の学術的同定、外部AI送出、SHO Reader/Editor/保存、TEI Meaning、PDF/A適合、Required/Deliveredはすべて別検証。検査用に架空のexample.orgリンクしか扱わない。MMI C-01/T2 G0-0未通過の正式な保存後出典再結合にはこの試験を代用しない。

今回のRunbook/Runnerは新公開Schema、二重Source Resolver、新Host/Registry、製品実装言語の採用を決めない。

## 2026-11-04 JST：固定MMI実CLIのGitHub Actionsを実観測（mock-only状態から更新）

SHO Draft #14 の tested head 3021e0e299afa1cf92da00157b0d052ca698eb8c で [GitHub Actions #41742148232](https://github.com/hat47x/sho-composer/actions/runs/41742148232) が **SUCCESS**。同一headのmock #41742148139 と G0 Python/Node #41742148289 も SUCCESS。

新しい [.github/workflows/sho-g1a-mmi-real.yml](../../.github/workflows/sho-g1a-mmi-real.yml) は、公開MMI repositoryを **commit afb1cdbd32af9b162399430496dc37e5ae013aed** でcheckout。実ステップにおいて git rev-parse HEAD が当該SHAと一致することを確認。Node 22、MMI自身のpackage-lock.jsonによる npm ci --ignore-scripts の後、mockの4ケースと実MMI CLIによるRI-L0-01/02 HTMLレンダリングを実行した。

MMI本体の呼出しは node --import tsx src/cli/bootstrap.ts render [fixture] --to html --root [temporary-workspace]。MMIのrenderDocumentHtml（MarkdownIt html:true、markdownMatrixPlugin、buildDocumentHtml）へ到達する経路であり、SHO実Readerではない。

| Fixture | 原文SHA-256 | 期待と一致した表示href順 | HTML SHA-256 | exit / Source保持 |
| --- | --- | --- | --- | --- |
| RI-L0-01 | 8868469affb2844f03759b0ea4714dcd1b923342b9aa93f1faa2b3805106548a | /a, /b, /a, /c, /d | a82f1a99cc4b52b47da3872b61bd2138b091b1f55b76a787146a161096a0f234 | 0 / unchanged |
| RI-L0-02 | 62000b4509ea42ec6f760adefabc4206ebe0217e57fb89700183d539867811c0 | /md, /angle, /html | d4a5e6f92f84929b42b689f5e0f643458d557068f6236356a02d7bf88595a195 | 0 / unchanged |

両ケースは独立期待のhref列と一致。stderr空、検証用Workspace直下に余分なファイルなし、Runner全体のresultはpass。HTML SHAは**固定されたこの環境の観測値**であり、他OS/他Plugin/他出力Profileに対する一般的な不変契約ではない。

### 判定と残る実証

- **M0-G1a**：固定版の実MMI CLI/HTML Rendererを使用した合成2文書の結果は確認済み。従来のmock-only/実MMI NOT RUNは当時の履歴。
- **M0-G1b (SHO Reader)**：実SHOのEditor/CLIが実消費したSource bytesとParser/Profile/Workspace条件を確認する試験はNOT RUN。
- **M0-G2 (SHO Writer)**：実SHOの局所byte-span Patch、no-op Save書込み0、保存→閉じる→再開、元のMarkdownのsyntax sugar/コメント/混在改行保持はNOT RUN。
- **M0-G3/4**：実Storageのversion/fence/ABA/復旧、Editor dirty buffer vs disk、実Browser DOM・クリック・外部リソース取得・AI送出はNOT RUN。MMI内部の実消費byteのE2束縛、C-01/T2 G0-0、出典意味・PDF納品・受領者側検証も別。
- --identityはRunnerの自己申告値。今回の固定CIではcheckoutを別ステップで検証したが、すべての環境・依存グラフを永続保証しない。URIがexample.orgという合成URLでもOSレベルの無通信を証明しない。

**Scope**：これらは実MMI CLIの特定Rendererの出力証拠であって、SHO製品Reader/Writerの完成、MMI学術引用の受理、SHOとMMIの本番連携、AIによる論文理解を意味しない。新しい共通Host/Registry/第二Document SSOTを導入せず、SHO自身のAuthoringと既存MMIの責務を保持する。後続コミットには同じCI結果を無条件で転用しない。
