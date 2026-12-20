import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Dockerfile builds a server that runs on its own, without node_modules.
  // Elsewhere, `next start` serves the build as before.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Waivers became part of Approvals (board 14): an address kept from before still leads there.
  redirects: async () => [{ source: "/waivers", destination: "/approvals", permanent: false }],
};

export default nextConfig;
