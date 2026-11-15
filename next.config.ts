import type { NextConfig } from "next";

const nextConfig: NextConfig = { typedRoutes: false, distDir: process.env.PETWORLD_E2E === "true" ? ".next-e2e" : ".next" };
export default nextConfig;
