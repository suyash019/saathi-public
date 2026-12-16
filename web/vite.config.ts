import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

// Offline: the service worker caches the app shell; patient data for offline use is cached
// in IndexedDB by the app itself (see src/lib/offline.ts), never by the service worker.
export default defineConfig(({ mode }) => ({
  define: mode === "demo" ? { "import.meta.env.VITE_FIXTURE_PREVIEW": JSON.stringify("true") } : undefined,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      manifest: {
        name: "Saathi",
        short_name: "Saathi",
        description: "An AI assistant for parents of disabled children. Turn school notes and care plans into cited answers, shared schedules and handovers for trusted caregivers.",
        theme_color: "#1f5f54",
        background_color: "#f7f6f2",
        display: "standalone",
        start_url: "/",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      workbox: {
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ["**/*.{js,css,html,svg,webp,woff2}"],
        runtimeCaching: [],
        // F2: web push handlers (push + notificationclick) live in public/push-sw.js.
        importScripts: ["push-sw.js"],
      },
    }),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4177" } },
}));
