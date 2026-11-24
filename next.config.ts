import type { NextConfig } from "next";
import path from 'node:path';

const nextConfig: NextConfig = {
  output: 'standalone',
  turbopack: { root: path.resolve(import.meta.dirname) },
  allowedDevOrigins: ['192.168.43.7'],
};

export default nextConfig;
