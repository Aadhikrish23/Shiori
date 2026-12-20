// Preloaded by `npm test` (--require): binds the module's database seam to the dev database for every test process.
import { bindStandaloneDb } from "../../standalone/bindStandaloneDb";

export const bound = bindStandaloneDb();
