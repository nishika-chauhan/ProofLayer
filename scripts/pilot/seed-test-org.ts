import { runSeedCli } from "../../apps/api/src/pilot/cli.js";

runSeedCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
