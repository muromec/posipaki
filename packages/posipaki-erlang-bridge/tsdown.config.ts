import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", config: "src/config/index.ts", "mapper-cli": "src/epmd/mapper-cli.ts" },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  platform: "node",
  target: "node18",
  fixedExtension: false,
});
