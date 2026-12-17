import type { NextConfig } from 'next';

const apiBaseUrl =
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || 'http://localhost:3001';

interface LocalRemotePattern {
  protocol: 'http' | 'https';
  hostname: string;
  port: string;
  pathname: string;
}

function buildLocalImagePatterns(): LocalRemotePattern[] {
  const patterns: LocalRemotePattern[] = [];
  const seen = new Set<string>();

  const add = (raw: string) => {
    try {
      const url = new URL(raw);
      const key = `${url.protocol}//${url.hostname}:${url.port}`;
      if (seen.has(key)) return;
      seen.add(key);
      patterns.push({
        protocol: url.protocol === 'https:' ? 'https' : 'http',
        hostname: url.hostname,
        port: url.port,
        pathname: '/**',
      });
    } catch {
      // Ignore malformed URLs.
    }
  };

  add(apiBaseUrl);
  add('http://localhost:3001');
  add('http://127.0.0.1:3001');
  // Future AWS deployment: add the CloudFront distribution domain here.
  return patterns;
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      ...buildLocalImagePatterns(),
    ],
  },
  output: 'standalone',
  transpilePackages: ['motion'],
};

export default nextConfig;
