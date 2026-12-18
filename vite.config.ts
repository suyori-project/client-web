import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/suyori.api.v1.": {
        target: process.env.SUYORI_API_TARGET ?? "http://127.0.0.1:8080",
        changeOrigin: true,
      },
      "/plugins": {
        target: process.env.SUYORI_PLUGIN_RUNNER_TARGET ?? "http://127.0.0.1:50051",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.{ts,tsx}"],
  },
});
