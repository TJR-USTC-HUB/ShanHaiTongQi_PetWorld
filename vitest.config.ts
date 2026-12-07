import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // Integration fixtures share the production paidPaymentId one-time trigger;
  // run files sequentially so cleanup cannot race another file toggling it.
  test: { environment: "node", include: ["tests/**/*.test.ts", "src/**/*.test.ts"], fileParallelism: false },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
