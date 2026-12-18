import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/games": "http://127.0.0.1:8787" } },
  build: {
    // The design prototype is its own page so the live table never loads it.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("index.html", import.meta.url)),
        prototipo: fileURLToPath(new URL("prototipo.html", import.meta.url)),
      },
    },
  },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
