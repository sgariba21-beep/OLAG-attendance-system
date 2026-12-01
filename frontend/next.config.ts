import type { NextConfig } from "next";
import os from "os";

// Collect all non-loopback IPv4 addresses on this machine so phones and other
// devices on the same network can load dev resources (fonts, HMR) without
// Next.js blocking them as cross-origin during development.
const localIPs: string[] = [];
if (process.env.NODE_ENV === "development") {
  const ifaces = os.networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    for (const addr of addrs ?? []) {
      if (addr.family === "IPv4" && !addr.internal) {
        localIPs.push(addr.address);
      }
    }
  }
}

// Sent with every response. Defence in depth: no XSS sink is known, these
// just make one less useful and stop other sites framing the dashboard.
const securityHeaders = [
  // No other site may show the dashboard in a frame (clickjacking). The CSP
  // line is the modern form; X-Frame-Options covers older browsers.
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  devIndicators: false,
  // Allow devices on the local network to load dev resources and HMR.
  allowedDevOrigins: localIPs,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
