import YahooFinance from 'yahoo-finance2'
import { assertSameOrigin, classifyTicker, CRYPTO_SYMBOL_TO_ID } from './prices.js'

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] })

const COINGECKO_COINS_LIST = 'https://api.coingecko.com/api/v3/coins/list'
const COINS_LIST_TTL_MS = 60 * 60 * 1000

/** Tickers are letters, digits, dot, dash and caret/equals (indices, FX). */
const TICKER_RE = /^[A-Z0-9.\-^=]{1,15}$/

export function normalizeTicker(raw) {
  const t = String(raw ?? '').trim().toUpperCase()
  return TICKER_RE.test(t) ? t : null
}

/**
 * Yahoo symbols to try, in order. A bare code that fails is retried as an ASX
 * listing (CBA → CBA.AX).
 */
export function yahooCandidates(ticker) {
  if (/\.[A-Z]{1,3}$/.test(ticker) || ticker.includes('-')) return [ticker]
  return [ticker, `${ticker}.AX`]
}

/** CoinGecko fallback only applies to plain 3–5 letter symbols (BTC, DOGE). */
export function isCryptoCandidate(ticker) {
  return /^[A-Z]{3,5}$/.test(ticker)
}

/**
 * Pick the most plausible coin for a symbol from /coins/list. Many junk tokens
 * reuse popular symbols, so prefer the id the prices endpoint already uses,
 * then a coin whose id is its own name.
 *
 * @param {Array<{ id: string, symbol: string, name: string }>} coins
 */
export function pickCoin(coins, ticker) {
  const sym = ticker.toLowerCase()
  const matches = coins.filter((c) => String(c.symbol).toLowerCase() === sym)
  if (matches.length === 0) return null
  const knownId = CRYPTO_SYMBOL_TO_ID[ticker]
  if (knownId) {
    const known = matches.find((c) => c.id === knownId)
    if (known) return known
  }
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return matches.find((c) => c.id === slug(c.name)) ?? matches[0]
}

async function yahooLookup(symbol) {
  try {
    const q = await yahooFinance.quote(symbol)
    if (!q || (!q.longName && !q.shortName)) return null
    return {
      ticker: q.symbol ?? symbol,
      longName: q.longName ?? null,
      shortName: q.shortName ?? null,
      exchange: q.exchange ?? null,
      quoteType: q.quoteType ?? null,
      source: 'yahoo',
    }
  } catch {
    return null
  }
}

let coinsCache = { at: 0, list: null }

async function coinGeckoCoins() {
  if (coinsCache.list && Date.now() - coinsCache.at < COINS_LIST_TTL_MS) {
    return coinsCache.list
  }
  const res = await fetch(COINGECKO_COINS_LIST, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`)
  const list = await res.json()
  if (!Array.isArray(list)) throw new Error('CoinGecko returned an unexpected payload')
  coinsCache = { at: Date.now(), list }
  return list
}

async function coinGeckoLookup(ticker) {
  try {
    const coin = pickCoin(await coinGeckoCoins(), ticker)
    if (!coin) return null
    return {
      ticker,
      longName: coin.name,
      shortName: coin.name,
      exchange: 'CCC',
      quoteType: 'CRYPTOCURRENCY',
      source: 'coingecko',
    }
  } catch {
    return null
  }
}

/**
 * Resolve a ticker to its security name and exchange.
 *
 * Symbols the prices endpoint already treats as crypto (BTC, ETH, SOL…) go to
 * CoinGecko first: on Yahoo, BTC is the Grayscale Bitcoin Mini Trust ETF and
 * SOL is an NYSE equity, which would mislabel the trade.
 */
export async function lookupTicker(ticker) {
  const isKnownCrypto = classifyTicker(ticker).kind === 'crypto' && !ticker.includes('-')
  if (isKnownCrypto) {
    const coin = await coinGeckoLookup(ticker)
    if (coin) return coin
  }

  for (const symbol of yahooCandidates(ticker)) {
    const hit = await yahooLookup(symbol)
    if (hit) return hit
  }

  if (!isKnownCrypto && isCryptoCandidate(ticker)) {
    return coinGeckoLookup(ticker)
  }
  return null
}

const CACHE_CONTROL = 's-maxage=3600, stale-while-revalidate=86400'

function sendJson(res, status, body, cache = true) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (cache) res.setHeader('Cache-Control', CACHE_CONTROL)
  res.end(JSON.stringify(body))
}

export async function sendLookupHttpResponse(req, res) {
  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('Allow', 'GET')
    res.end()
    return
  }
  if (!assertSameOrigin(req, res)) return

  const url = new URL(req.originalUrl || req.url || '/', 'http://localhost')
  const ticker = normalizeTicker(url.searchParams.get('ticker'))
  if (!ticker) {
    sendJson(res, 400, { error: 'Invalid or missing ticker' }, false)
    return
  }

  const result = await lookupTicker(ticker)
  if (!result) {
    sendJson(res, 404, { error: 'No match', ticker }, false)
    return
  }
  sendJson(res, 200, result)
}

/**
 * Vercel Node serverless: GET /api/lookup?ticker=NKE
 * → { ticker, longName, shortName, exchange, quoteType, source }
 */
export default async function handler(req, res) {
  await sendLookupHttpResponse(req, res)
}
