import { defineConfig, transformWithEsbuild } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    {
      name: "treat-tsx-files-as-jsx",
      async transform(code, id) {
        if (!/\/src\/.*\.(tsx|ts)$/.test(id)) {
          return null;
        }
        return transformWithEsbuild(code, id, {
          loader: "tsx",
          jsx: "automatic",
        });
      },
    },
    react(),
  ],
  optimizeDeps: {
    esbuildOptions: {
      loader: {
        ".ts": "tsx",
        ".tsx": "tsx",
      },
    },
  },
});
