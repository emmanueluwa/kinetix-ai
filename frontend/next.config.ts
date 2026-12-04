import type { NextConfig } from "next";

const rawApiOrigin =
  process.env.NEXT_PUBLIC_API_BASE_URL || "https://onrender.com";
const apiOrigin = rawApiOrigin.replace(/\/+$/, "");

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://google.com",
  "style-src 'self' 'unsafe-inline' https://googleapis.com https://google.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://gstatic.com",
  `connect-src 'self' ${apiOrigin} https://google.com https://googleapis.com https://*.r2.cloudflarestorage.com https://*.supabase.co`,
  "frame-src 'self' https://google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

const nextConfig: NextConfig = {
  cacheComponents: false,
  partialPrefetching: false,
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Cross-Origin-Opener-Policy",
            value: "same-origin-allow-popups",
          },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), browsing-topics=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
        ],
      },
    ];
  },
};

export default nextConfig;
