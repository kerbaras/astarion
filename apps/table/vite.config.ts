import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/games": "http://127.0.0.1:8787" } },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
