/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,

  // Do NOT ship browser source maps to clients (the default, made explicit):
  // they'd expose original source. If client-side error monitoring needs
  // symbolication, upload maps to the collector out-of-band rather than serving
  // them publicly. Server-side maps stay for prod stack traces (never served).
  productionBrowserSourceMaps: false,

  // Bundle optimization
  experimental: {
    optimizePackageImports: ['lucide-react'],
  },

  // Image optimization
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 60,
  },

  async rewrites() {
    // Client error reports post to a same-origin relay (pages/api/client-errors)
    // that forwards to the runtime ERROR_REPORT_URL collector. Exposed OUTSIDE
    // `/api/*` because nginx routes that namespace to the backend services.
    return [
      { source: '/client-errors', destination: '/api/client-errors' },
      // /marketplace is deliberately NOT a route. It used to serve the plugin
      // directory under its own name, which put two unrelated meanings of
      // "marketplace" in one namespace: the directory, and `/marketplace/register`,
      // the AWS Marketplace entitlement landing AWS POSTs its fulfillment form to.
      // They were kept apart only by `source` being an exact path, and a wildcard
      // or a reorder would have sent a buyer's single-use token to a plugin list
      // that answers 200 and never reads the body. The directory lives at /plugins;
      // a stray /marketplace now 404s, which is loud rather than silent.
    ];
  },

  async headers() {
    // Security headers are NOT set here. The Content-Security-Policy carries a
    // per-request script nonce, so `proxy.ts` builds it for every document
    // response (policy in src/lib/csp.ts); a static one here would be a SECOND
    // policy the browser enforces alongside it (two policies are intersected).
    // X-Frame-Options, nosniff, HSTS, Permissions-Policy and the default
    // Referrer-Policy belong to the gateway nginx (deploy/*/nginx/nginx.conf),
    // which fronts every deploy target, so each reaches the browser once.
    return [
      {
        // Curated plugin icons: content-hashed file names (scripts/generate-plugin-icons.mjs),
        // so a changed logo is a new URL and the old one can be cached forever.
        source: '/plugin-icons/(.*)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        // Cache static assets aggressively
        source: '/_next/static/(.*)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
};

// Bundle analysis: `npx next analyze` (Turbopack's own analyzer). The webpack
// plugin `@next/bundle-analyzer` does not see a Turbopack build at all.
module.exports = nextConfig;
