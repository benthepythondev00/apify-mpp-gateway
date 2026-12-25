# Apify MPP Gateway: HTTP 402 and MCP JSON-RPC Payments (Stripe SPT + Tempo USDC)

**Apify MPP Gateway** is an MIT-licensed, zero-dependency Node.js and Python implementation of the **Machine Payments Protocol (MPP)** (`draft-httpauth-payment` and `draft-payment-transport-mcp`) that wraps 10 live, public `benthepythondev` Apify Actors behind HTTP `402 Payment Required` and MCP JSON-RPC `-32042` paywalls. Autonomous AI agents can discover pricing via `/openapi.json` (`x-payment-info`) and pay per Actor run using **Tempo USDC** micropayments or **Stripe Shared Payment Tokens (SPT)** without manual signups or static API keys.

Built and maintained by [benthepythondev](https://apify.com/benthepythondev) (also behind [Listingrail](https://listingrail.com/)). Every Actor ID, public status, and `PAY_PER_EVENT` rate in `catalog.json` was verified directly against the live Apify API on **2026-12-25**.

## How does Machine Payments Protocol (MPP) work with Apify Actors?

MPP operationalizes HTTP `402 Payment Required` using the IETF `Payment` HTTP Authentication Scheme so an AI agent can pay for a single Apify Actor run inside one request cycle:

1. **Discovery (free, HTTP 200):** The agent reads `GET /openapi.json` (excluded from 402 paywalls for MPPScan and `mpp.dev` indexing) or `GET /v1/actors` to inspect inputs and `x-payment-info` offers.
2. **Challenge (HTTP 402):** The agent calls `POST /v1/actors/{slug}/run` without credentials. The gateway responds with `402 Payment Required` and a `WWW-Authenticate: Payment` header containing HMAC-SHA256 bound challenges for both `tempo` (USDC) and `stripe` (SPT).
3. **Credential (retry):** The agent fulfills one challenge via its wallet or Stripe SPT and retries the request with `Authorization: Payment <base64url>`.
4. **Verification and delivery (HTTP 200):** The gateway verifies the challenge binding, expiry, replay nonce, and payment rail, executes the Apify Actor via `APIFY_TOKEN`, and returns the dataset rows alongside a `Payment-Receipt` header.

Over **Model Context Protocol (MCP)** JSON-RPC 2.0 (`src/mcp_server.mjs`), calling `run_actor` without payment returns error code `-32042` (`httpStatus: 402`) with the same challenges. Retrying with `params._meta["org.paymentauth/credential"]` executes the Actor and returns the dataset rows with `result._meta["org.paymentauth/receipt"]`.

## How do MPP rails compare to direct Apify billing?

| Access path | Auth mechanism | Payment rail | Best fit | Discovery format |
| --- | --- | --- | --- | --- |
| Direct Apify Store | `APIFY_TOKEN` | Apify `PAY_PER_EVENT` account balance | High-volume pipelines with an existing Apify account | [apify.com/benthepythondev](https://apify.com/benthepythondev) |
| Apify Hosted MCP | `APIFY_TOKEN` | Apify account balance | Native MCP clients already signed into Apify | [mcp.apify.com](https://mcp.apify.com/) |
| MPP HTTP 402 (`tempo`) | `Authorization: Payment` | Tempo USDC stablecoin (`$0.05` to `$0.20` per run) | Autonomous agents paying per call with zero signup | `GET /openapi.json` (`x-payment-info`) |
| MPP HTTP 402 (`stripe`) | `Authorization: Payment` | Stripe Shared Payment Token (`$0.50` card batch) | Enterprise and fiat agent wallets using Stripe SPT | `GET /openapi.json` (`x-payment-info`) |
| MPP over MCP (`-32042`) | `_meta["org.paymentauth/credential"]` | Tempo USDC or Stripe SPT | MCP tool callers supporting `draft-payment-transport-mcp` | `server.json`, `tools/list` |

## Which Apify Actors are pre-configured in catalog.json?

All 10 Actors below are live, public `PAY_PER_EVENT` Actors published by `benthepythondev` on Apify Store (rates verified against `api.apify.com/v2/acts` on **2026-12-25**):

| Actor | Category | Apify PPE (Free tier) | Tempo USDC offer | Stripe SPT batch offer |
| --- | --- | --- | --- | --- |
| [Google Maps Business Scraper](https://apify.com/benthepythondev/google-maps-business-scraper) | Local Leads | `$0.005` start + `$0.004`/item | `0.10 USDC` (up to 20 items) | `$0.50 USD` (up to 100 items) |
| [Zillow Search Scraper](https://apify.com/benthepythondev/zillow-scraper) | Real Estate | `$0.00005` start + `$0.002`/item | `0.05 USDC` (up to 20 items) | `$0.50 USD` (up to 200 items) |
| [Reddit Scraper](https://apify.com/benthepythondev/reddit-scraper) | Social Media | `$0.005` start + `$0.003`/item | `0.08 USDC` (up to 20 items) | `$0.50 USD` (up to 150 items) |
| [TikTok Profile & User Videos Scraper](https://apify.com/benthepythondev/tiktok-profile-videos-scraper) | Social Media | `$0.00005` start + `$0.0015`/item | `0.05 USDC` (up to 25 items) | `$0.50 USD` (up to 250 items) |
| [Amazon Bestsellers Scraper](https://apify.com/benthepythondev/amazon-bestsellers-scraper) | E-Commerce | `$0.00005` start + `$0.001`/item | `0.05 USDC` (up to 40 items) | `$0.50 USD` (up to 400 items) |
| [Threads User Posts Scraper](https://apify.com/benthepythondev/threads-user-posts-scraper) | Social Media | `$0.00005` start + `$0.003`/item | `0.08 USDC` (up to 20 items) | `$0.50 USD` (up to 150 items) |
| [Craigslist Real Estate Scraper](https://apify.com/benthepythondev/craigslist-real-estate-scraper) | Real Estate | `$0.00005` start + `$0.01`/item | `0.15 USDC` (up to 12 items) | `$0.50 USD` (up to 45 items) |
| [Instagram Posts Scraper](https://apify.com/benthepythondev/instagram-posts-scraper) | Social Media | `$0.00005` start + `$0.0015`/item | `0.05 USDC` (up to 25 items) | `$0.50 USD` (up to 250 items) |
| [YouTube Video Metadata Scraper](https://apify.com/benthepythondev/youtube-video-metadata-scraper) | Video | `$0.00005` start + `$0.0015`/item | `0.05 USDC` (up to 25 items) | `$0.50 USD` (up to 250 items) |
| [GitHub Repository Intelligence](https://apify.com/benthepythondev/github-repository-intelligence) | Developer Tools | `$0.00005` start + `$0.02`/item | `0.20 USDC` (up to 8 items) | `$0.50 USD` (up to 22 items) |

## Quickstart: How do you run the gateway locally?

No `npm install` is required for the core gateway, MCP server, or test suite (Node.js 20+ and Python 3.10+ standard libraries only).

```bash
git clone https://github.com/benthepythondev00/apify-mpp-gateway.git
cd apify-mpp-gateway

# Run the automated HTTP 402 and MCP -32042 test suites
npm test
python3 -m unittest discover -s tests -p "test_*.py" -v

# Run the self-contained 402 -> Credential -> 200 Receipt demo
node examples/client-402-flow.mjs
```

### Start the HTTP 402 gateway against live Apify and Stripe

```bash
export APIFY_TOKEN="apify_api_..."
export MPP_SECRET_KEY="$(openssl rand -hex 32)"
export MPP_REALM="your-gateway.example.com"
export MPP_BASE_URL="https://your-gateway.example.com"
export STRIPE_SECRET_KEY="sk_live_..."
export MPP_TEMPO_RECIPIENT="0xYourTempoWalletAddress"

npm start
```

Inspect the live OpenAPI 3.1 discovery document and 402 challenge headers:

```bash
bash examples/curl-quickstart.sh http://localhost:4242
```

### Use with the official `mppx` SDK

`examples/mppx-server.mjs` shows how to wire `mppx/server` (`stripe.spt` + `tempo.charge`) directly in front of any Actor in `catalog.json`:

```bash
npm install mppx stripe
node examples/mppx-server.mjs
```

### Start the MCP JSON-RPC `-32042` stdio server

```bash
APIFY_TOKEN="apify_api_..." MPP_SECRET_KEY="$(openssl rand -hex 32)" npm run start:mcp
```

## Security and protocol guarantees

- **Challenge binding (`draft-httpauth-payment`):** Every challenge ID is an HMAC-SHA256 digest over `(realm, method, intent, request, expires)`. Tampering with the amount, currency, resource path, or expiry invalidates the credential.
- **Replay protection:** `ReplayGuard` tracks redeemed challenge IDs until expiry and rejects duplicate submissions with HTTP `402` (`challenge_replayed`).
- **Discovery never paywalled:** `GET /health`, `GET /openapi.json`, `GET /v1/actors`, and `GET /llms.txt` always return HTTP `200` so MPPScan, `mpp.dev`, and AI agents can read `x-payment-info` offers before spending.
- **Honest scope:** Live on-chain Tempo settlement requires configuring a Tempo verifier callback or running `examples/mppx-server.mjs` with `mppx`. Local CI tests use opt-in `allowTestProofs` (disabled by default in production).

## Related live products

- **Apify Store Publisher:** [https://apify.com/benthepythondev](https://apify.com/benthepythondev) (direct PAY_PER_EVENT Actor runs and Apify Console schedules)
- **Apify Hosted MCP:** [https://mcp.apify.com/](https://mcp.apify.com/) (managed remote MCP transport for Apify Actors)
- **Listingrail:** [https://listingrail.com/](https://listingrail.com/) (unified 22-portal real estate listings API, monitors, and bulk data feeds)

## License

MIT. See [LICENSE](LICENSE).
