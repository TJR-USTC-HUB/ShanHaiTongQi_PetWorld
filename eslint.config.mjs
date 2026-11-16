import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const compat = new FlatCompat({ baseDirectory: __dirname });
const config = [...compat.extends("next/core-web-vitals", "next/typescript"), { ignores: [".next/**", ".next-e2e/**", ".next-live/**", "node_modules/**", "coverage/**", "playwright-report/**", "test-results/**"] }, { files: ["next-env.d.ts"], rules: { "@typescript-eslint/triple-slash-reference": "off" } }];
export default config;
