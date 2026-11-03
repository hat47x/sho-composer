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
