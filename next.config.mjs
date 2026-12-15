const development = process.env.NODE_ENV === 'development';

/** @type {import('next').NextConfig} */
const config = {
  poweredByHeader: false,
  experimental: { cpus: 2 },
  async headers() {
    const script = development ? "'self' 'unsafe-eval'" : "'self'";
    const style = development ? "'self' 'unsafe-inline'" : "'self'";
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Content-Security-Policy', value: `default-src 'none'; script-src ${script}; style-src ${style}; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` },
    ] }];
  },
};

export default config;
