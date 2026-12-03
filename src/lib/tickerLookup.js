/**
 * Browser client for `/api/lookup`: resolves a ticker to its security name and
 * exchange so the Add Trade form can auto-fill Name and Market.
 */

/** Yahoo exchange code → TradeForm market. Codes not listed leave the market alone. */
const EXCHANGE_TO_MARKET = Object.freeze({
  NYQ: 'NYSE',
  NYSE: 'NYSE',
  NYA: 'NYSE',
  NMS: 'NASDAQ',
  NGM: 'NASDAQ',
  NCM: 'NASDAQ',
  NAS: 'NASDAQ',
  NAQ: 'NASDAQ',
  NASDAQ: 'NASDAQ',
  ASX: 'ASX',
  LSE: 'OTHER',
  CCC: 'CRYPTO',
})

/**
 * @param {{ exchange?: string | null, quoteType?: string | null } | null} result
 * @returns {string | null} market value, or null to keep the user's selection
 */
export function marketForLookup(result) {
  if (!result) return null
  if (String(result.quoteType ?? '').toUpperCase() === 'CRYPTOCURRENCY') return 'CRYPTO'
  return EXCHANGE_TO_MARKET[String(result.exchange ?? '').toUpperCase()] ?? null
}

/** Best display name for a lookup hit. */
export function nameForLookup(result) {
  return String(result?.longName || result?.shortName || '').trim()
}

export const LOOKUP_CACHE_PREFIX = 'pp:lookup:'
export const LOOKUP_CACHE_TTL_MS = 60 * 60 * 1000

function cacheKey(ticker) {
  return `${LOOKUP_CACHE_PREFIX}${ticker}`
}

/** @returns {{ hit: boolean, result: object | null }} */
export function readLookupCache(ticker, now = Date.now()) {
  try {
    const raw = window.sessionStorage.getItem(cacheKey(ticker))
    if (!raw) return { hit: false, result: null }
    const entry = JSON.parse(raw)
    if (!entry || typeof entry.at !== 'number' || now - entry.at > LOOKUP_CACHE_TTL_MS) {
      window.sessionStorage.removeItem(cacheKey(ticker))
      return { hit: false, result: null }
    }
    return { hit: true, result: entry.result ?? null }
  } catch {
    return { hit: false, result: null }
  }
}

export function writeLookupCache(ticker, result, now = Date.now()) {
  try {
    window.sessionStorage.setItem(cacheKey(ticker), JSON.stringify({ at: now, result }))
  } catch {
    // Storage full or disabled — lookups still work, just uncached.
  }
}

/**
 * Look up a ticker. Hits and confirmed misses are cached in sessionStorage for
 * an hour; network or server errors are not cached and throw.
 *
 * @param {string} rawTicker
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ ticker: string, longName: string | null, shortName: string | null, exchange: string | null, quoteType: string | null } | null>}
 */
export async function lookupTicker(rawTicker, { signal, fetchImpl = fetch } = {}) {
  const ticker = String(rawTicker ?? '').trim().toUpperCase()
  if (!ticker) return null

  const cached = readLookupCache(ticker)
  if (cached.hit) return cached.result

  const res = await fetchImpl(`/api/lookup?ticker=${encodeURIComponent(ticker)}`, {
    // Without this, Vite's dev html fallback serves index.html for /api paths.
    headers: { Accept: 'application/json' },
    signal,
  })
  if (res.status === 404 || res.status === 400) {
    writeLookupCache(ticker, null)
    return null
  }
  if (!res.ok) throw new Error(`Lookup failed (HTTP ${res.status})`)
  const result = await res.json()
  writeLookupCache(ticker, result)
  return result
}
