import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Agent runs use child processes, Playwright and git; keep these out of the bundle.
  serverExternalPackages: ["playwright-core", "@axe-core/playwright", "axe-core", "postgres"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
