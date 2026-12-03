import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOOKUP_CACHE_PREFIX,
  LOOKUP_CACHE_TTL_MS,
  lookupTicker,
  marketForLookup,
  nameForLookup,
  readLookupCache,
  writeLookupCache,
} from './tickerLookup.js'
import {
  isCryptoCandidate,
  normalizeTicker,
  pickCoin,
  yahooCandidates,
} from '../../api/lookup.js'

function memoryStorage() {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  }
}

describe('marketForLookup', () => {
  it.each([
    ['NYQ', 'NYSE'],
    ['NYSE', 'NYSE'],
    ['NYA', 'NYSE'],
    ['NMS', 'NASDAQ'],
    ['NGM', 'NASDAQ'],
    ['NAS', 'NASDAQ'],
    ['NAQ', 'NASDAQ'],
    ['NASDAQ', 'NASDAQ'],
    ['ASX', 'ASX'],
    ['LSE', 'OTHER'],
    ['CCC', 'CRYPTO'],
  ])('%s → %s', (exchange, market) => {
    expect(marketForLookup({ exchange, quoteType: 'EQUITY' })).toBe(market)
  })

  it('leaves the market alone for unmapped exchanges', () => {
    expect(marketForLookup({ exchange: 'PCX', quoteType: 'ETF' })).toBeNull()
    expect(marketForLookup({ exchange: 'KLS', quoteType: 'EQUITY' })).toBeNull()
    expect(marketForLookup(null)).toBeNull()
  })

  it('treats any cryptocurrency quote as CRYPTO', () => {
    expect(marketForLookup({ exchange: null, quoteType: 'CRYPTOCURRENCY' })).toBe('CRYPTO')
  })
})

describe('nameForLookup', () => {
  it('prefers longName, falls back to shortName', () => {
    expect(nameForLookup({ longName: 'NIKE, Inc.', shortName: 'Nike' })).toBe('NIKE, Inc.')
    expect(nameForLookup({ longName: null, shortName: 'Nike' })).toBe('Nike')
    expect(nameForLookup(null)).toBe('')
  })
})

describe('api/lookup helpers', () => {
  it('normalizes and validates tickers', () => {
    expect(normalizeTicker(' nke ')).toBe('NKE')
    expect(normalizeTicker('cba.ax')).toBe('CBA.AX')
    expect(normalizeTicker('BTC-USD')).toBe('BTC-USD')
    expect(normalizeTicker('')).toBeNull()
    expect(normalizeTicker('a b')).toBeNull()
    expect(normalizeTicker('<script>')).toBeNull()
  })

  it('retries bare codes with .AX, but not suffixed or pair symbols', () => {
    expect(yahooCandidates('CBA')).toEqual(['CBA', 'CBA.AX'])
    expect(yahooCandidates('CBA.AX')).toEqual(['CBA.AX'])
    expect(yahooCandidates('VOD.L')).toEqual(['VOD.L'])
    expect(yahooCandidates('BTC-USD')).toEqual(['BTC-USD'])
  })

  it('only tries CoinGecko for 3–5 letter symbols', () => {
    expect(isCryptoCandidate('BTC')).toBe(true)
    expect(isCryptoCandidate('DOGE')).toBe(true)
    expect(isCryptoCandidate('BT')).toBe(false)
    expect(isCryptoCandidate('CBA.AX')).toBe(false)
    expect(isCryptoCandidate('ABCDEF')).toBe(false)
  })

  it('picks the canonical coin over symbol squatters', () => {
    const coins = [
      { id: 'batcat', symbol: 'btc', name: 'batcat' },
      { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin' },
      { id: 'pepe-classic', symbol: 'pepec', name: 'Pepe Classic' },
      { id: 'foo-token-v2', symbol: 'foo', name: 'Foo Token' },
      { id: 'foo-token', symbol: 'foo', name: 'Foo Token' },
    ]
    expect(pickCoin(coins, 'BTC').id).toBe('bitcoin')
    expect(pickCoin(coins, 'FOO').id).toBe('foo-token')
    expect(pickCoin(coins, 'PEPEC').id).toBe('pepe-classic')
    expect(pickCoin(coins, 'NOPE')).toBeNull()
  })
})

describe('lookupTicker (client)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { sessionStorage: memoryStorage() })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const nke = {
    ticker: 'NKE',
    longName: 'NIKE, Inc.',
    shortName: 'Nike, Inc.',
    exchange: 'NYQ',
    quoteType: 'EQUITY',
  }

  it('fetches once and serves repeats from sessionStorage', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => nke }))
    expect(await lookupTicker('nke', { fetchImpl })).toEqual(nke)
    expect(await lookupTicker('NKE', { fetchImpl })).toEqual(nke)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe('/api/lookup?ticker=NKE')
    expect(fetchImpl.mock.calls[0][1].headers.Accept).toBe('application/json')
  })

  it('caches confirmed misses', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    expect(await lookupTicker('ZZZZ', { fetchImpl })).toBeNull()
    expect(await lookupTicker('ZZZZ', { fetchImpl })).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('does not cache server errors', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    await expect(lookupTicker('NKE', { fetchImpl })).rejects.toThrow(/HTTP 500/)
    expect(readLookupCache('NKE').hit).toBe(false)
  })

  it('expires entries after an hour', () => {
    const t0 = 1_000_000
    writeLookupCache('NKE', nke, t0)
    expect(readLookupCache('NKE', t0 + LOOKUP_CACHE_TTL_MS - 1)).toEqual({ hit: true, result: nke })
    expect(readLookupCache('NKE', t0 + LOOKUP_CACHE_TTL_MS + 1).hit).toBe(false)
    expect(window.sessionStorage.getItem(`${LOOKUP_CACHE_PREFIX}NKE`)).toBeNull()
  })
})
