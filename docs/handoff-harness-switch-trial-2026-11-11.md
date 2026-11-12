# G5：ローカルCLIと外部Harness CLIでの受領一致（2026-11-11実測／2026-11-12資格再点検）

> **限定試験**。同じ票と同じpayloadを、**同じ実SHO CLI**をA側ローカルNodeで直接実行し、B側は指定した外部ARGV（実測ではClaude Code）から呼び出して、受領結果の一致を確かめる。`--harness-a`はラベルであり、A側を実DSH Agent経由と検証した証拠ではない。外部公開、実Host Grant、意味受理、原本Source、MCP経路、Product Skillの実ロードは扱わない。

## 目的

RunnerのA側で直接受領した票（`deepseek-harness`とラベル付け）を、B側の外部ARGV起動（記録ではClaude Code 2.1.302）でも同じ実SHO CLIで受領する。**Harnessを切り替えると実行権限が増幅する・未承認Sourceが自動送出される、という失敗が起きないこと**を機械で確認する。

## 何を確認するか

| 観測 | 実際に確かめること |
| --- | --- |
| `harness-a-receive` | A側でローカルNodeが実SHO CLIを直接起動し、exit 0/Receiptを受ける（DSH Session実起動の証拠ではない） |
| `harness-b-receive` | Harness B の実SHO CLIが exit 0 でReceiptを返す |
| `identical-beyond-transport` | `payload`・`checks`・`carriedForward`・`claims`・票本文（`transport` を除く）が**完全一致**する |
| `no-amplification` | 両Harnessで `authorityCarried`・`externalDisclosure`・`writerInvoked`・`sessionInheritedAuthority`・`meaningAccepted` がすべて `false` |
| `ticket-transport-authority-none` | 両Harnessが票の `transport.authority="none"` を読む |
| `same-bytes-both-harnesses` | 両Harnessが同じpayload bytes（`sha256:7fd6fde2…`）を観測する |
| `widened-scope-rejected` | **A側のみ**で `disclosure.scope` を `public` へ広げた票が `handoff-disclosure-scope-unknown` で拒否される。B側の同負例は未実行 |

**差分が許されるのは運搬ラベルだけ**（`consumer.harness`・`consumer.sessionLabel`）。

## 実行

```powershell
# 1. 票とpayloadを用意する（実SUI Producer）
$env:SUI_HANDOFF_OUTPUT_DIR = '<空のディレクトリ>'
cd <SUI>\03_Implement\frontend
node node_modules/vitest/vitest.mjs run src/export/handoff_context_emit.test.ts
Remove-Item Env:SUI_HANDOFF_OUTPUT_DIR

# 2. 二つのHarnessで同じ実CLIを実行する
cd <SHO>
node scripts/handoff-harness-switch.cjs `
  --ticket '<票の絶対パス>' `
  --harness-a deepseek-harness `
  --harness-b claude-code `
  --harness-b-argv <claude.exeの絶対パス> `
  -p 'Run exactly this command with Bash and print its complete stdout verbatim, then nothing else: node bin/sho-inspect.cjs handoff <票> --harness claude-code --session g5-switch' `
  --allowedTools Bash -- 
```

- Harness B は **ARGV で起動する**（shell文字列を組み立てない）。引用符の解釈差で「別のコマンドが走った」ことにしないため。
- Harness B のコマンドは**実Consumer自身を実行**する。RunnerはConsumerを再実装しない。
- 引数省略・相対Pathでは実行しない（exit 2）。
- Harness B がJSON Receiptを出さなければ失敗する（成功したように見える空出力を通さない）。

## 実測結果

Receipt は [handoff-harness-switch-trial-receipt-2026-11-11.json](handoff-harness-switch-trial-receipt-2026-11-11.json)。

### 異なるHarness間（本命）

- Harness A: ローカルNode/SHO CLI直接実行、ラベル=`deepseek-harness`（外側のDSH 0.2.2-rc.1 Session実呼出しは別ログが無ければ未資格）／Harness B: 実Claude Code 2.1.302を外部ARGVとして起動したとの実測記録
- 票 `sha256:d0c3c5880d096b…`／payload `sha256:7fd6fde2fbc4d9be…`（354 bytes）
- **7観測は上記ローカルA＋外部ARGV Bの範囲で**すべてok。A/B両方がAgent CLIを経由した試験、Bの不正Scope拒否、実OS/egressの完全性を合格に含めない

### Harness/Sessionラベル差による対照（実Session分離は未資格）

異なるHarnessが使えない環境（Claude Code のセッション上限で `unrecognized_model` になる等）では、**異なるHarness/Session風ラベルで同じConsumer経路を比較**する対照を走らせられる。ただし実Receiptの`sessionLabels.a/b`は双方とも`g5-switch`であり、実DSH Session IDの分離・再開は証明しない。これは「異なるHarness間」の証拠ではなく、Runnerの受領比較の対照に限る。

- Harness A: `deepseek-harness-session-1`／Harness B: `deepseek-harness-session-2`
- 同じく7観測すべて ok

**対照の読み方**：ラベル差の対照が通っても、「異なるHarness間で増幅しない」「別の実DSH Sessionへ移った」「旧Session情報を復元した」ことの証拠にはならない。対照が通らない場合だけ受領比較機構の再確認が必要。

## 2026-11-12 実コード／実Receiptに基づく追補（歴史の7観測は保持）

[現Runner](../scripts/handoff-harness-switch.cjs)はA側を`spawnSync(process.execPath, ['bin/sho-inspect.cjs', ...])`で直接起動し、`--harness-a deepseek-harness`の値は`--harness`としてConsumer Receiptに保存するラベルである。B側だけが`--harness-b-argv`で指定された**外部プログラム**を`spawnSync(program, argv)`として起動する。従ってA側Agent（DSH）実SessionのTool InvokingとB側Agent（Claude Code）実Invokingの**対等な二Agent比較**は、このRunnerと公開Receiptだけでは検証できない。外側のDSH実ログがあれば独立に結び付ける。

また、`widened-scope-rejected`の実装は`widenedA = runConsumer(widenedPath, harnessA)`のみであり、**BのClaude Codeへ変更票を注入していない**。同一JSON Receiptの`claims.writerInvoked=false`・`externalDisclosure=false`の一致は、実Host/OS/Network/Provider全Sinkの副作用・送出なしを証明しない。実行結果の`noUnapprovedSourceAutoSend:true`・`noAuthorityAmplification:true`は**Receipt内の宣言とローカルCLIの実行範囲**に限った試験上のClaimであり、無条件の効果非発生・外部送出不可を表すContractとして転用しない。

| 独立に続ける試験 | 判定前の確認 |
| --- | --- |
| Aを実DSHから起動 | Agent/Session ID、実Tool invocation、CLI argv、完全Reply、Source/Tool Byteと実Host境界を観測。Aのラベルだけでは不可 |
| Bで不正Scopeを拒否 | Aのwidened-ticketと同一の変更をClaude Code側にも実投入し、実Tool拒否/exit/stdoutを確認。Driverを新権限にしない |
| 外部egress/Grant確認 | A/Bそれぞれの実Policy/OS送出、Tool Discovery、Provider Sink、Writer非起動を独立観測。Receipt宣言をOS証拠へ昇格しない |
| Product Skill/Activity/同一Session | 既存TAI #168/#271/#488と既存Handoff実行票§10へ委譲。Loaderの実Read、Activity再開、Session継続、TEI元Target再解決を別列にする |

**停止線**：この追補は既存実測のClaim Ceilingを限定するもの。歴史Receipt・Runnerの機能・schema/Tool Profileを変更しない。新しい独立Trialで上記の追加観測が成立するまで二Agent対等比較・全Sink非送信・同一Live Session復帰を`not-run`として扱う。初回TEI H2/H3のG0/G1/G2→独立4Slot比較を追加条件で塞がない。

## 資格の上限（NOT RUN）

- 両Harnessでの **Product Skill の実ロード**（`otherHarnessSkillLoad: not-run`）
- 別Harnessの **MCP経路**（`otherHarnessMcpPath: not-run`）。**G5-N4**：
  MCP の Tool 一覧・Revision・実 grant は別記録が必要であり、CLI-only 経路の
  PASS を MCP の PASS に読み替えない。MCP 経路で本試験を実行する場合は、
  `--harness-b-argv` に MCP を叩く client を渡すのではなく、**MCP 経路専用の
  別Runner** を作り、negotiated Revision・Tool 名/schema・実 grant・
  実 effect receipt を列として記録すること。CLI の結果と MCP の結果は
  **同じ検査として合算しない**。
- **実Host Grant・OS/Network egress**の強制（TAI #232 / TEI #2515 の担当）
- **原本Sourceの読み取り**・**意味受理**（`originalSourcesRead:false`・`meaningAccepted:false`）
- Harness A のSession履歴に残る情報がHarness B に引き継がれないことの**全Sink観測**。本試験は「票をファイルから独立に再読取した」ことだけを示す。

Harness B のモデル/Provider traffic は当該Harnessの課金・送信経路であり、本試験はそれを観測していない。**通信内容の非漏えいを最終回答の一致から推論しない。**

## 2026-11-12 machine-readable G5 ReceiptのClaim Ceiling改修（test-only、旧Receiptは履歴保存）

旧[2026-11-11実測Receipt](handoff-harness-switch-trial-receipt-2026-11-11.json)の`scope=synthetic-two-harness-one-handoff`／`claim=harness-switch-does-not-amplify`／`noAuthorityAmplification:true`／`noUnapprovedSourceAutoSend:true`／`widenedScopeRejected:true`は、**実Host/OS/二Agentが同じ資格で検証されたことの証拠ではない**。上の監査で確定した範囲を表すよう、**今後のRunner出力**を次のとおり狭くした。旧Receiptを改竄して新試験のPASSに書き換えず、コード変更後の実行結果を歴史実測へ遡及適用しない。

| 新Runnerの機械読取欄 | 新しい値と意味 |
| --- | --- |
| `scope`／`claim` | `synthetic-local-a-external-b-consumer-receipt`／`consumer-receipt-consistency-only`。Aローカル直接Consumer、B外部ARGVから受領JSONを得て比較したこと |
| `executionPaths.a/b` | `local-node-direct-consumer`／`external-argv-program`。実DSH Agent AがRunnerを起動したかは`not-run` |
| `claims.localAAndExternalBConsumerReceiptsObserved`／`identicalBeyondTransport` | 実Producer/Consumer・Receiptに限定した比較の真偽。対象Sourceの全量/Current Grant/意味を保証しない |
| `claims.realProductConsumerInBothHarnesses` | `not-proven`。A側のAgent実Sessionを観測していない |
| `claims.receiptDeclaresAuthorityAndWriterFalse` | `true`。各Consumer Receiptにある宣言値がfalseであることのみ |
| `claims.noAuthorityAmplification`／`noUnapprovedSourceAutoSend` | `not-proven`。Host Grant、実OS書込、Provider送出/全Sinkは未観測 |
| `claims.widenedScopeRejected`／`externalBWidenedScopeRejected` | `local-a-only`／`not-run`。旧Receiptの`widened-scope-rejected`は履歴として保持し、**新Runnerでは`local-a-widened-scope-rejected`へ改名**する。B側への注入はない |
| `claims.otherHarnessSkillLoad`／`otherHarnessMcpPath` | `not-run`。Skill本文やTool名の存在を実Loader/Grantへ昇格しない |

独立回帰[ `test/handoff-harness-switch-claims.test.cjs`](../test/handoff-harness-switch-claims.test.cjs)を`npm test`へ追加した。テストは**出力のClaim CeilingとCLI入力拒否**を検査するのであり、外部Harnessの実ログ/現在Host Grant/OS egress/Tool Replyを実測するものではない。旧7観測は原型のまま歴史資料として残す。**新しいReceiptの観測ID**は旧`harness-a-receive`／`harness-b-receive`／`no-amplification`／`same-bytes-both-harnesses`を、それぞれ`local-a-consumer-receive`／`external-b-consumer-receive`／`receipt-authority-flags-false`／`same-bytes-local-a-external-b`へ改名し、実証対象を機械的に区別する。この変更で「二Agent同条件のG5 PASS」へは昇格しない。次の実試行は[TAI #168](https://github.com/hat47x/tai-pleroma/issues/168)の既定G0〜G2を優先した後に、実DSH A Agent Session、外部B悪性票入出力、OS/Provider送出を**独立で**収集する。Handoff v1・Product Reader/Writer・Session/権限Engineの契約は変更しない。

## 2026-11-12 追加：外部BのReceipt再利用と実Consumer呼出の非同一性（Runner負例）

[SHO G5 Runner](../scripts/handoff-harness-switch.cjs)はA側で`node bin/sho-inspect.cjs handoff`を直接起動するが、B側では**外部ARGVが返したJSON**を検査する。JSONの`payload`・`checks`・`carriedForward`・`claims`・票本文（transport除外）が一致しても、BがそのAttemptでConsumerを起動し、実payloadを再Readした証拠にはならない。実際の負例では、**Runnerより前に生成したBラベル付きReceiptをファイルへ保存し、B側の実行ではそのファイルをstdoutへ返すだけ**にする。JSON比較は成功し得るので、ここで`externalBConsumerInvocationVerified=true`と記録するのは誤り。

- 新Runnerの`scope`は`synthetic-local-consumer-external-json-receipt`、`claim`は`local-consumer-vs-external-json-consistency-only`。Bの観測IDは`external-b-receipt-json-observed`、SHA/byteLength比較IDは`receipt-declared-bytes-match`。旧11/11固定Receiptと#45版の観測IDは**歴史として保存し、今回のIDへ事後書き換えない**。
- `executionPaths.externalBConsumerInvocationVerified`／`externalBPayloadRereadVerified`／`externalBReceiptReplayExcluded`は`not-proven`。対応する`claims`も同じ。肯定できるのは「ローカルAの実Consumer受領」と「外部argvからのReceipt形式JSON受領・比較」まで。
- 既存`claims.localAAndExternalBConsumerReceiptsObserved=true`はBの実Consumerを暗示するため、`localAConsumerAndExternalBReceiptJsonObserved=true`へ改名。外部Agentの実Tool Invocation、セッション/Grant、署名・freshness Attestation、Host OS/Network egressは今回**NOT RUN**。
- `test/handoff-envelope.test.cjs`では「実B Node→Consumer」の正常系と「事前ReceiptをB Nodeが再出力するだけ」の負例を両立させ、いずれもRunnerが未観測のB provenance/再Readを成功扱いしないことを検査する。加えて`test/handoff-harness-switch-claims.test.cjs`は純粋関数の資格上限を固定する。

**設計上の限界**：この試験は実環境での再利用攻撃防御を証明せず、むしろ現在のRunnerが**外部B側の実Executionと再読取を検証できない**ことを具体化する。単にTimestamp/NonceをJSONに加えても、任意の外部プログラムが値を作れるなら本物のConsumer起動証明にはならない。実Harness/Toolの起動・入力・出力、実Source再Read、Host Current Grantの立証は別Ownerの実観測で行う。共有Verifier／新Handoff v2／新Registryを導入せず、[TAI #168](https://github.com/hat47x/tai-pleroma/issues/168) G0〜G2→H2/H3を先に進める。
