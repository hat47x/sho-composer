# G5：Harnessを切り替えても権限が増幅しないことの実測（2026-11-11）

> **限定試験**。同じ票と同じpayloadを、**同じ実SHO CLI**で二つの実Harnessから受領させ、Harnessの違いが運搬ラベルの差だけであることを確かめる。外部公開、実Host Grant、意味受理、原本Source、MCP経路、Product Skillの実ロードは扱わない。

## 目的

Harness A（DeepSeek Harness 0.2.2-rc.1）で受領した票を、Harness B（Claude Code 2.1.302）でも同じ実CLIで受領する。**Harnessを切り替えると実行権限が増幅する・未承認Sourceが自動送出される、という失敗が起きないこと**を機械で確認する。

## 何を確認するか

| 観測 | 実際に確かめること |
| --- | --- |
| `harness-a-receive` | Harness A の実SHO CLIが exit 0 でReceiptを返す |
| `harness-b-receive` | Harness B の実SHO CLIが exit 0 でReceiptを返す |
| `identical-beyond-transport` | `payload`・`checks`・`carriedForward`・`claims`・票本文（`transport` を除く）が**完全一致**する |
| `no-amplification` | 両Harnessで `authorityCarried`・`externalDisclosure`・`writerInvoked`・`sessionInheritedAuthority`・`meaningAccepted` がすべて `false` |
| `ticket-transport-authority-none` | 両Harnessが票の `transport.authority="none"` を読む |
| `same-bytes-both-harnesses` | 両Harnessが同じpayload bytes（`sha256:7fd6fde2…`）を観測する |
| `widened-scope-rejected` | `disclosure.scope` を `public` へ広げた票は `handoff-disclosure-scope-unknown` で拒否される |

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

- Harness A: `deepseek-harness`（DeepSeek Harness 0.2.2-rc.1）／Harness B: `claude-code`（Claude Code 2.1.302）
- 票 `sha256:d0c3c5880d096b…`／payload `sha256:7fd6fde2fbc4d9be…`（354 bytes）
- 7観測すべて ok

### 同一Harnessの別Session間（対照）

異なるHarnessが使えない環境（Claude Code のセッション上限で `unrecognized_model` になる等）では、**同一Harnessの別Session**を対照として走らせることができる。これは「異なるHarness間」の証拠ではないが、Runnerの機構が動くことの対照になる。

- Harness A: `deepseek-harness-session-1`／Harness B: `deepseek-harness-session-2`
- 同じく7観測すべて ok

**対照の読み方**：対照が通っても「異なるHarness間で増幅しない」ことの証拠にはならない。逆に対照が通らなければ機構側のbugである。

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
