import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Dockerfile builds a server that runs on its own, without node_modules.
  // Elsewhere, `next start` serves the build as before.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
};

export default nextConfig;
