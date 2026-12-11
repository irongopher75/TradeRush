import { chargeInterest, runTool } from "./organizerClient.js";

await runTool(() => chargeInterest(process.argv.slice(2)));
