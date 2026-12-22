import { runBulkEndorseCli } from "../../apps/api/src/pilot/cli.js";

runBulkEndorseCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
