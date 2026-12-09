import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);
const compat = new FlatCompat({ baseDirectory: __dirname, resolvePluginsRelativeTo: dirname(require.resolve("eslint-config-next")) });
// 外部 Three.js 发行包保留上游内容；项目自己编写的脚本继续检查。
const config = [...compat.extends("next/core-web-vitals", "next/typescript"), { ignores: [".next/**", ".next-*/**", "node_modules/**", "coverage/**", "playwright-report/**", "test-results/**", "experiments/v5-pocket-keepsake-demo/assets/three.min.js", "experiments/v5-pocket-keepsake-demo/assets/GLTFLoader.js"] }, { files: ["next-env.d.ts"], rules: { "@typescript-eslint/triple-slash-reference": "off" } }];
export default config;
