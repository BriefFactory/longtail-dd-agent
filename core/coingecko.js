// CoinGecko API client. Onchain (GeckoTerminal) endpoints work keyless through
// the public GeckoTerminal API; with COINGECKO_API_KEY the same paths are served
// from CoinGecko's /onchain API (demo or pro), which also unlocks top holders.
import { fetchJson } from './http.js';

const GT_PUBLIC = 'https://api.geckoterminal.com/api/v2';
const CG_PUBLIC = 'https://api.coingecko.com/api/v3';
const CG_PRO = 'https://pro-api.coingecko.com/api/v3';

export const NETWORK = 'solana';

export class CoinGeckoClient {
  /**
   * @param {import('./http.js').Ledger} ledger
   * @param {{apiKey?: string, plan?: 'demo'|'pro', fetchImpl?: Function}} opts
   */
  constructor(ledger, { apiKey, plan, fetchImpl } = {}) {
    this.ledger = ledger;
    this.apiKey = apiKey || '';
    this.plan = this.apiKey ? (plan === 'demo' ? 'demo' : 'pro') : 'public';
    this.fetchImpl = fetchImpl;
  }

  get hasKey() {
    return Boolean(this.apiKey);
  }

  _onchainBase() {
    if (this.plan === 'pro') return `${CG_PRO}/onchain`;
    if (this.plan === 'demo') return `${CG_PUBLIC}/onchain`;
    return GT_PUBLIC;
  }

  _headers() {
    if (this.plan === 'pro') return { 'x-cg-pro-api-key': this.apiKey };
    if (this.plan === 'demo') return { 'x-cg-demo-api-key': this.apiKey };
    return {};
  }

  async onchain(path, label, docs) {
    const url = `${this._onchainBase()}${path}`;
    return fetchJson(
      this.ledger,
      { url, source: this.plan === 'public' ? 'CoinGecko onchain (GeckoTerminal)' : `CoinGecko onchain API (${this.plan})`, label, docs, headers: this._headers() },
      { fetchImpl: this.fetchImpl },
    );
  }

  async coins(path, label, docs) {
    const base = this.plan === 'pro' ? CG_PRO : CG_PUBLIC;
    return fetchJson(
      this.ledger,
      { url: `${base}${path}`, source: 'CoinGecko API', label, docs, headers: this._headers() },
      { fetchImpl: this.fetchImpl },
    );
  }

  searchPools(query) {
    return this.onchain(`/search/pools?query=${encodeURIComponent(query)}&network=${NETWORK}`, `Search Solana pools for "${query}"`, 'https://docs.coingecko.com/reference/search-pools');
  }
  tokenWithTopPools(mint) {
    return this.onchain(`/networks/${NETWORK}/tokens/${mint}?include=top_pools`, 'Token data + top pools', 'https://docs.coingecko.com/reference/token-data-contract-address');
  }
  tokenInfo(mint) {
    return this.onchain(`/networks/${NETWORK}/tokens/${mint}/info`, 'Token info: holders, security, socials', 'https://docs.coingecko.com/reference/token-info-contract-address');
  }
  poolOhlcv(pool, timeframe = 'hour', aggregate = 1, limit = 168) {
    return this.onchain(
      `/networks/${NETWORK}/pools/${pool}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}&currency=usd`,
      `OHLCV candles (${aggregate} ${timeframe})`,
      'https://docs.coingecko.com/reference/pool-ohlcv-contract-address',
    );
  }
  poolTrades(pool) {
    return this.onchain(`/networks/${NETWORK}/pools/${pool}/trades`, 'Recent trades in main pool', 'https://docs.coingecko.com/reference/pool-trades-contract-address');
  }
  newPools(page = 1) {
    return this.onchain(`/networks/${NETWORK}/new_pools?page=${page}&include=base_token,dex`, 'Newest Solana pools', 'https://docs.coingecko.com/reference/latest-pools-network');
  }
  trendingPools(duration = '1h') {
    return this.onchain(`/networks/${NETWORK}/trending_pools?duration=${duration}&include=base_token,dex`, `Trending Solana pools (${duration})`, 'https://docs.coingecko.com/reference/trending-pools-network');
  }
  topHolders(mint) {
    return this.onchain(`/networks/${NETWORK}/tokens/${mint}/top_holders`, 'Top token holders', 'https://docs.coingecko.com/reference/top-token-holders-token-address');
  }
  coin(id) {
    return this.coins(
      `/coins/${encodeURIComponent(id)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`,
      'CoinGecko coin profile: rank, ATH, categories',
      'https://docs.coingecko.com/reference/coins-id',
    );
  }
}
