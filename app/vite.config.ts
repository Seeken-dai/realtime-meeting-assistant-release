import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

export default defineConfig({
  plugins: [react()],
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    // 顶层 await / 最新语法直达 Electron 32+ 的 Chromium，不再降转译
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true,
  },
});
