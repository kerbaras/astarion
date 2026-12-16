import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:4173" } },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
