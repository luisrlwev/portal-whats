import { marketingPages } from './src/public-site.mjs';

const development = process.env.NODE_ENV === 'development';

/** @type {import('next').NextConfig} */
const config = {
  poweredByHeader: false,
  experimental: { cpus: 2 },
  async redirects() {
    return marketingPages.map(path => ({
      source: path,
      has: [{ type: 'host', value: 'portal-whats\\.vercel\\.app' }],
      destination: `https://citasporwhats.com${path}`,
      permanent: true,
    }));
  },
  async headers() {
    const script = development ? "'self' 'unsafe-eval'" : "'self'";
    const style = development ? "'self' 'unsafe-inline'" : "'self'";
    const policy = `default-src 'none'; script-src ${script}; style-src ${style}; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
    const tagManager = 'https://www.googletagmanager.com';
    const analytics = `${tagManager} https://*.google-analytics.com`;
    const analyticsPolicy = policy.replace(`script-src ${script}`, `script-src ${script} ${tagManager}`).replace(
      "connect-src 'self'; img-src 'self'", `connect-src 'self' ${analytics} https://*.google.com; img-src 'self' ${analytics}`,
    );
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Content-Security-Policy', value: policy },
    ] }, ...['/login', '/dashboard'].map(source => ({ source, headers: [
      { key: 'Content-Security-Policy', value: policy + "; manifest-src 'self'; worker-src 'self'" },
    ] })), { source: '/conectar-whatsapp', headers: [
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
      { key: 'Content-Security-Policy', value: policy.replace(`script-src ${script}`, `script-src ${script} https://connect.facebook.net`).replace(
        "connect-src 'self'; img-src 'self'", "connect-src 'self' https://www.facebook.com https://graph.facebook.com; img-src 'self' https://www.facebook.com; frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com https://m.facebook.com https://staticxx.facebook.com",
      ) },
    ] }, ...marketingPages.map(source => ({
      source,
      has: [{ type: 'host', value: 'citasporwhats\\.com' }],
      headers: [{ key: 'Content-Security-Policy', value: analyticsPolicy }],
    }))];
  },
};

export default config;
