# SUI→SHO横断試験のMachine Receipt資格上限（2026-11-12）

既存の`scripts/handoff-cross-product.cjs`は、SUIの**実Producerコード**（固定済み合成入力）→SHOの**実Consumer CLI**→SUI側のTicket Digest再照合を行う。任意の`--tei-root`はTEI CLIによる**read-only Catalog観測の引用**であり、SHOによる元TEI Subjectの再解決ではない。試験のSourceファイル、歴史Receipt、`yi.handoff.context/v1`、354-byte固定Expectedは変更しない。

[SHO #47](https://github.com/hat47x/sho-composer/pull/47)は別G5 Runnerの外部Bが旧Receipt JSONを返すだけでも一致する負例、[SHO #48](https://github.com/hat47x/sho-composer/pull/48)は同MarkdownでもTEI Source・対象IDが異なる負例を実Consumer/CLIで検証した。本Runnerへもそれらの**観測上限**を適用する。

## Machine Claimの読み方

| 確認項目 | このRunnerの到達点 | ここからは推定できない |
| --- | --- | --- |
| SUI Producer／SHO Consumer | 固定Producerの実Vitest出力、SHO CLI実受領、Payload Byte/Digest、SUI moduleのTicket Digest review | 本番Source全文、Ownerによる意味の受理 |
| `harness-switch` 観測ID（歴史互換） | **同じNode→SHO CLIを別Harness名で呼んだ**とき、Consumerが申告するClaimsは同じ | 別AI Agent Sessionの呼出し、現在Tool Grant、実OS/Provider送出の非発生 |
| `second-session`／`new-process-rereceive` | 新Nodeプロセス・別`sessionLabel`での再Read | 同一Live Harness Sessionを再開・移植したこと |
| `conversation-replay`／`tampered-authority` | Ticketへ禁止の履歴・Grantフィールドを注入するとSHO Consumerが拒否 | Agent側に別経路の履歴・Tool Grantが存在しないこと |
| `partial-receipt` | Payloadを100 Byteに切り詰めると拒否 | 任意の部分Tool Reply／失われたTool Callを検出すること |
| TEI CLIの引用（任意） | 実TEI CLIによるCatalog read-only観測をTicketへ引用 | TEI Source・Workspace・Scope・Occurrenceの同一性、現在Target再解決、三製品間での意味受理 |
| `receiptReturnedAndIndependentlyReviewed` | 別SUI Producer moduleが**Ticket Digest**を照合 | 過去ReceiptのReplay防止、Host署名、外部Agentが今回実行した証拠 |
| G4-N3 | 新しいConsumerは編集済み過去Receiptを**読み込まない** | 過去Receiptを読み込む経路でのReplay拒否（経路自体なし） |

Machine Receiptの`scope`は`synthetic-two-product-one-handoff`／`synthetic-two-product-handoff-with-tei-catalog-citation`、`claim`は`producer-consumer-receipt-consistency-only`とする。ラベルだけでの`harnessSwitchDoesNotAmplify`、権限持込全般、外部履歴非転送、三製品意味連携、部分Tool Reply安全性は`not-proven`。実Harness Session/Grant/外部Network Egress／TEI独立再解決は`not-run`のまま。

`qualifiedClaims`は結果表現を限定する**純粋関数**であり、Policy Engineや第二Authorizerではない。`test/handoff-cross-product-claims.test.cjs`で独立Expectedを使い、Ubuntu/Windows既存CIで判定する。別repo実Producerを起動するフル横断TrialはこのCIに含まれないため、CI成功は当該Trialの再実行証拠ではない。

## 次の受入順

1. [TAI QH §10](https://github.com/hat47x/tai-pleroma/blob/main/docs/yi-constellation/cross-product-handoff-execution-tickets-2026-11-11.md)のQH-P0を既存Productの実CLIで実施。実TEI SourceのQualified TargetをIndependent Expectedで固定し、Product/SHOが**元対象を独立再解決したか**を別列R/Cで判定する。TEIのread-only CLI引用だけならTのみ限定PASSとしR/CはNOT RUN。
2. 機密情報を外部送信する試験は[TAI #232](https://github.com/hat47x/tai-pleroma/issues/232)の実Host/OS基準による。Product側のTicket申告は現在GrantやRecipient拒否の代用にしない。
3. 同一Agent Session継続、Tool Reply、Product Skill実Load、旧Receipt Replay拒否は各Harness実ログで独立に評価する。先行[TAI #168](https://github.com/hat47x/tai-pleroma/issues/168)のG0→G1→G2／初回4Slot比較適格0/4を変えない。
