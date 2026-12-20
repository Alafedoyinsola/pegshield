import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Served from a sub-path on GitHub Pages, so asset URLs are relative.
export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  server: { port: 5173, fs: { allow: [".."] } }, // the app imports ../deployments/*.json
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
