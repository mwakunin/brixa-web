import type { NextConfig } from "next";

import { API_URL } from "./src/lib/env";
import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  // The Dockerfile builds a server that runs on its own, without node_modules.
  // Elsewhere, `next start` serves the build as before.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Waivers became part of Approvals (board 14): an address kept from before still leads there.
  redirects: async () => [{ source: "/waivers", destination: "/approvals", permanent: false }],
  headers: async () => [{ source: "/:path*", headers: securityHeaders({ apiUrl: API_URL, development: process.env.NODE_ENV === "development" }) }],
  // Nobody needs to be told what serves the app.
  poweredByHeader: false,
};

export default nextConfig;
