import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./", // works from any folder, including a GitHub Pages project site
  plugins: [react()],
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 900 },
  test: { include: ["test/**/*.test.{ts,tsx}"], testTimeout: 60000 },
});
