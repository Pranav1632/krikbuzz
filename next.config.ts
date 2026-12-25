import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Native/db clients stay outside the bundler and load from node_modules at runtime.
  serverExternalPackages: ['pg', 'ioredis', 'ws', 'bcryptjs', 'dotenv'],
  // Cap build workers so `next build` also succeeds on small Always Free VMs / low-RAM laptops.
  experimental: {
    cpus: 2,
  },
};

export default nextConfig;
