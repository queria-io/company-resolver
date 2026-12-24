import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// 正引きと逆引きの索引 (pnpm build:data が置く public/data/) は、Vite の publicDir (既定の public/) として静的アセットに入る
export default defineConfig({
  plugins: [cloudflare()],
  server: {
    // pnpm dev は今までどおり http://localhost:8787 で動かす
    port: 8787,
    // src/assets.ts は ASSETS を https://assets.local/ の URL で読む。開発では ASSETS を Vite の開発サーバーが返すので、この Host を通す
    allowedHosts: ["assets.local"],
  },
});
