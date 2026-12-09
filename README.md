<div align="center">

# Long Tail DD

**A due-diligence agent for long-tail Solana tokens. Every number in its brief links to the exact CoinGecko API call behind it.**

[**Live app**](https://brieffactory.github.io/longtail-dd-agent/) · [Demo video](docs/demo.mp4) · [Launch scout feed](https://brieffactory.github.io/longtail-dd-agent/?view=scout) · [How it works](#architecture)

Built for **Long Tail: a CoinGecko API Hackathon on Solana**, AI Agents track.

![Report for a token launched three hours earlier](docs/screenshots/01-report.png)

</div>

## The problem

Thousands of Solana tokens launch every day. A trader looking at one has a few minutes to answer a few questions: can someone print more of it, can my account be frozen, who holds the supply, is the liquidity real, and how old is this thing? Scanners give you a score with no receipts. AI chatbots give you fluent paragraphs with numbers that may be invented.

Long Tail DD gives you both the judgement and the receipts. You paste a mint or a symbol. The agent:

1. **Plans and gathers.** It calls CoinGecko's onchain API for pools, liquidity, volume, holders, security fields, OHLCV and trades, and reads the mint account directly from Solana. It adapts as it goes: a pool that is hours old gets 5-minute candles, a CoinGecko-listed coin gets its rank and all-time high pulled, and a symbol query gets a clone check.
2. **Cross-checks.** It compares CoinGecko's mint authority, freeze authority and supply with the live mint account and flags any disagreement.
3. **Judges with an explicit rulebook.** 35 rules cover active authorities, Token-2022 traps (permanent delegate, transfer fees, hooks, pausable, frozen-by-default), thin or spoofed liquidity, holder and developer concentration, brand-new pools, wash-like churn, wallet dominance and ticker clones. The rules can only reference facts, never raw numbers.
4. **Writes a cited brief.** Each figure in the brief is a citation. Click it to see the request, the JSON path, the raw value and the fetch time. Then **re-fetch it live** to check that it still matches.
5. **Acts on its own.** Every hour a GitHub Actions schedule runs the **launch scout**. It screens tokens launched this week that are trending on CoinGecko, publishes which passed and why the rest were dropped, and needs no server and no paid API.

No API key, paid model or backend is needed. The whole thing runs from a static page.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/02-evidence.png" alt="Evidence drawer: request, JSON path, raw value and live re-verification"/><br/><sub><b>Every number has receipts.</b> Click a figure to see the call, the JSON path and the raw value, then re-fetch it live.</sub></td>
<td width="50%"><img src="docs/screenshots/03-flags.png" alt="Red flags, holder concentration and the CoinGecko vs Solana cross-check"/><br/><sub><b>Rules, not vibes.</b> Red flags cite their facts, and CoinGecko's security fields are checked against the chain.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/04-scout.png" alt="Launch scout: hourly autonomous screening of new Solana launches"/><br/><sub><b>Autonomous launch scout.</b> Hourly screening of the week's trending launches, with a reason for every drop.</sub></td>
<td width="50%"><img src="docs/screenshots/05-ledger.png" alt="Evidence ledger listing every API call"/><br/><sub><b>Evidence ledger.</b> Every request the agent made, with status, latency and the raw response one click away.</sub></td>
</tr>
</table>

## How CoinGecko API is used

CoinGecko data drives every number, flag and sentence. Without a key the agent uses the public onchain API (served by GeckoTerminal). With `COINGECKO_API_KEY` the same paths go to `api.coingecko.com/api/v3/onchain` (demo) or `pro-api.coingecko.com/api/v3/onchain` (pro/Analyst), and top-holder data is added.

| Endpoint | What the agent uses it for |
|---|---|
| `GET /onchain/search/pools?query=…&network=solana` | Resolve a symbol to a mint. It ranks candidates by liquidity backed by real volume, so clones with spoofed pool reserves lose, and it counts same-ticker clones. |
| `GET /onchain/networks/solana/tokens/{mint}?include=top_pools` | Price, FDV, market cap, total liquidity, 24h volume and supply. Top pools give the main pool, liquidity share, pool age, price change, and buyers vs sellers. |
| `GET /onchain/networks/solana/tokens/{mint}/info` | Holder count and distribution (top 10, 11-20, 21-40, rest), mint and freeze authority, honeypot check, developer holding, GT score, socials. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{hour\|minute}` | Price chart, window change, drawdown from peak and volatility. Pools under 48h old automatically get 5-minute candles. |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Order flow: unique wallets, buy share of volume, and whether one wallet dominates. |
| `GET /onchain/networks/solana/trending_pools` and `/new_pools` | The launch scout's universe. |
| `GET /coins/{id}` | For listed coins: market-cap rank, all-time high, distance from it, 30-day change. |
| `GET /onchain/networks/solana/tokens/{mint}/top_holders` | With a paid key: the largest single holder and labels. |

Each response is recorded in an **evidence ledger**. Each number becomes a **fact** that names its ledger call and JSON path, for example `F7 liquidity_usd = $1.30M ← C2 data.attributes.total_reserve_in_usd`. CoinGecko is credited wherever its data appears.

## How Solana is used

- **On-chain truth for the token.** `getAccountInfo` (jsonParsed) on the mint gives the token program (SPL or Token-2022), mint authority, freeze authority, supply, decimals and every **Token-2022 extension**: permanent delegate, transfer fee and its authority, transfer hook, default account state and pausable. Scanners often miss these.
- **Cross-source verification.** CoinGecko's security fields and supply are compared with the chain on every run, and disagreements are flagged as risks.
- **Solana wallet attestation.** "Attest on Solana" hashes the report's evidence (every fact and call) with SHA-256 and writes `LongTailDD v1 <mint> score=<n> sha256=<hash>` to Solana through the **Memo program**, signed by the user's wallet (Phantom, Solflare or Backpack). Anyone can later recompute the hash from the JSON export to prove what a brief was based on, and when.
- **Wallet risk scan** (CLI and MCP). `getTokenAccountsByOwner` lists every token a wallet holds, and the agent scores each one, riskiest first.

## Architecture

![Architecture](docs/architecture.svg)

One dependency-free ES-module engine (`core/`) runs unchanged in four places: the browser, the CLI, an MCP server and the hourly GitHub Action.

**Grounding guarantees**

- The **ledger** records every request: its URL or RPC body, status, latency and timestamp. API keys travel only in headers and never appear in the ledger (tested).
- The **fact table** is the only source of numbers. Rules and writers reference facts through `{fact_key}` placeholders.
- The **deterministic writer** (the default) composes sentences only from facts that exist, so it has no way to hallucinate a number.
- The **optional LLM writer** works with any OpenAI-compatible endpoint, including a free local Ollama. The model must cite numbers through placeholders, and a **grounding check** rejects any draft that contains a number of its own. When a draft is rejected, the deterministic writer takes over and the trace says why.
- **Re-verification**: any fact can be re-fetched from the live API in one click.

## Run it

**Web:** open the [live app](https://brieffactory.github.io/longtail-dd-agent/). To run it locally (Node 18+, no install step):

```bash
git clone https://github.com/BriefFactory/longtail-dd-agent && cd longtail-dd-agent
npm run serve            # http://localhost:5173
```

**CLI**

```bash
node cli/ltdd.js JUP                                   # by symbol
node cli/ltdd.js DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 --md bonk.md --json bonk.json
node cli/ltdd.js scout --limit 8                       # screen this week's trending launches
node cli/ltdd.js wallet <solana-wallet-address>        # score every token a wallet holds
```

**MCP server** (Claude Code, Cursor, Codex or any MCP client). It exposes `token_due_diligence`, `scout_new_launches` and `wallet_risk_scan`:

```bash
claude mcp add longtail-dd -- node /absolute/path/to/longtail-dd-agent/cli/mcp.js
```

**Configuration** is optional. Copy `.env.example` to `.env`:

| Variable | Purpose |
|---|---|
| `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` | Higher limits and top holders (`demo` or `pro`) |
| `SOLANA_RPC_URL` | RPC for the CLI, MCP server and scout (default: public mainnet) |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Optional OpenAI-compatible writer, e.g. `http://localhost:11434/v1` + `qwen2.5:7b` |

The web app has its own Settings panel for a CoinGecko key (kept in the tab only) and an RPC URL.

**Tests:** `npm test` runs 23 offline tests against recorded API responses. They check that every citation resolves to a real call, that JSON paths reproduce each value, that a chain/CoinGecko mismatch is caught, that Token-2022 extensions are parsed, that ungrounded LLM drafts are rejected, that keys never leak, and that every rule only uses facts it declares.

## Project layout

```
core/      engine: http+ledger, coingecko, solana, agent, rules, summarize, render, scout, attest
web/       static app (index.html, app.js, styles.css): GitHub Pages
cli/       ltdd CLI, MCP server, dev server, site builder
test/      node:test suites + recorded fixtures
.github/   hourly scout + Pages deploy workflow
```

## Built during the hackathon

Everything in this repository was written from scratch during the Long Tail build window (December 2026). It is not based on a template or a Builder Kit recipe.

---

Data provided by [CoinGecko](https://www.coingecko.com/en/api) (onchain data via [GeckoTerminal](https://www.geckoterminal.com)) and Solana RPC. This is a research tool, not financial advice. MIT licensed.
