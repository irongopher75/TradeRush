import { skipStep, runTool } from "./organizerClient.js";

await runTool(() => skipStep(process.argv.slice(2)));
