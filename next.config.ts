import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Native/db clients stay outside the bundler and load from node_modules at runtime.
  serverExternalPackages: ['pg', 'ioredis', 'ws', 'bcryptjs', 'dotenv', 'web-push'],
  // Cap build workers so `next build` also succeeds on small Always Free VMs / low-RAM laptops.
  experimental: {
    cpus: 2,
  },
  async headers() {
    return [
      {
        // The service worker must always be revalidated so updates roll out immediately.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
    ];
  },
};

export default nextConfig;
