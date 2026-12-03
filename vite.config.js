import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const apiModuleUrl = (file) => pathToFileURL(path.join(__dirname, 'api', file)).href

/** Dev-only routes for the Vercel functions in api/: path → [module, export]. */
const DEV_API_ROUTES = {
  '/api/prices': [apiModuleUrl('prices.js'), 'sendPricesHttpResponse'],
  '/api/lookup': [apiModuleUrl('lookup.js'), 'sendLookupHttpResponse'],
}

/**
 * Dev: handle GET /api/prices and /api/lookup before Vite html fallback rewrites SPA routes.
 * stack.unshift runs this first. Browsers must send Accept: application/json (not the fetch default that looks like a wildcard for HTML).
 */
function pricesApiDevPlugin() {
  return {
    name: 'portfoliopilot-prices-api-dev',
    enforce: 'pre',
    configureServer(server) {
      const handler = async (req, res, next) => {
        let pathname
        try {
          pathname = new URL(req.url || '/', 'http://dev.local').pathname
        } catch {
          next()
          return
        }
        const route = DEV_API_ROUTES[pathname]
        if (!route) {
          next()
          return
        }
        try {
          const mod = await import(route[0])
          await mod[route[1]](req, res)
        } catch (e) {
          console.error(`[vite] ${pathname} handler failed:`, e)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'text/plain; charset=utf-8')
            res.end(e?.message || String(e))
          }
        }
      }

      const stack = server.middlewares.stack
      if (Array.isArray(stack)) {
        stack.unshift({
          route: '',
          handle: handler,
        })
      } else {
        server.middlewares.use(handler)
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [pricesApiDevPlugin(), tailwindcss(), react()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.js'],
  },
})
