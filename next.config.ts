import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH?.trim();
if (basePath && (!basePath.startsWith("/") || basePath === "/")) throw new Error("NEXT_PUBLIC_BASE_PATH 必须是以 / 开头的子路径");

function localDevOrigins(): string[] {
  const hosts = new Set<string>(["localhost", "127.0.0.1"]);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) hosts.add(entry.address);
    }
  }
  return Array.from(hosts);
}

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  basePath: basePath || undefined,
  // The static host serves directory indexes. Next dev needs the explicit file and LAN origins.
  ...(process.env.NODE_ENV === "development" && {
    allowedDevOrigins: localDevOrigins(),
    rewrites: async () => [{ source: "/cuotiben/", destination: "/cuotiben/index.html" }],
  }),
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
};

export default nextConfig;
