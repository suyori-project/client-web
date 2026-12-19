import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Vite resolves JASSUB's relative worker, font and WebAssembly URLs.
  optimizeDeps: { exclude: ["jassub"] },
  worker: { format: "es" },
  build: { license: { fileName: "licenses.md" } },
  server: {
    port: 5173,
    proxy: {
      "/suyori.api.v1.": {
        target: process.env.SUYORI_API_TARGET ?? "http://127.0.0.1:8080",
        changeOrigin: true,
      },
      "/plugins/storage_local/files/": {
        target:
          process.env.SUYORI_PLUGIN_RUNNER_TARGET ?? "http://127.0.0.1:50051",
        changeOrigin: true,
        headers: { Cookie: "", Authorization: "" },
      },
      "/ws/watch-together/": {
        target: process.env.SUYORI_API_TARGET ?? "http://127.0.0.1:8080",
        ws: true,
      },
      "/sessions/": {
        target: process.env.SUYORI_WORKER_TARGET ?? "http://127.0.0.1:8081",
        changeOrigin: true,
        headers: { Cookie: "", Authorization: "" },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.{ts,tsx}"],
  },
});
