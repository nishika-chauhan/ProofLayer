import { runSyncFeedbackCli } from "../../apps/api/src/pilot/cli.js";

runSyncFeedbackCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
