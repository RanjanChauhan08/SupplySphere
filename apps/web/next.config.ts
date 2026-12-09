import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Self-contained server bundle for the Docker image (only the files it needs, no full node_modules).
  output: 'standalone',
  // Pin the root to this app so the standalone layout never depends on files in parent folders.
  outputFileTracingRoot: path.join(__dirname),
};

export default nextConfig;
