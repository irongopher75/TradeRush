import { aiStatus, runTool } from "./organizerClient.js";

await runTool(() => aiStatus(process.argv.slice(2)));
