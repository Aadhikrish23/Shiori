import { startStandalone } from "./standalone";

startStandalone().catch((err) => {
  console.error("Shiori failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
