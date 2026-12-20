import { startStandalone } from "./standalone";
import { ConfigError } from "./config/validate";
import { errorFields } from "./utils/logFields";
import { consoleLogger } from "./standalone/logger";

startStandalone().catch((err) => {
  // A configuration problem names the missing keys and nothing else, so it is printed as is. Any other failure (database,
  // Redis) is logged by name and code only: those messages can carry connection strings or query arguments.
  if (err instanceof ConfigError) console.error(err.message);
  else consoleLogger.error("Shiori failed to start", errorFields(err));
  process.exit(1);
});
