const development = process.env.NODE_ENV === 'development';

/** @type {import('next').NextConfig} */
const config = {
  poweredByHeader: false,
  experimental: { cpus: 2 },
  async redirects() {
    return ['/', '/demo', '/guia-agendar-citas-por-whatsapp'].map(path => ({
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
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Content-Security-Policy', value: policy },
    ] }, { source: '/conectar-whatsapp', headers: [
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
      { key: 'Content-Security-Policy', value: policy.replace(`script-src ${script}`, `script-src ${script} https://connect.facebook.net`).replace(
        "connect-src 'self'; img-src 'self'", "connect-src 'self' https://www.facebook.com https://graph.facebook.com; img-src 'self' https://www.facebook.com; frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com https://m.facebook.com https://staticxx.facebook.com",
      ) },
    ] }];
  },
};

export default config;
