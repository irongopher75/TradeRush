import { overrideFeature, runTool } from "./organizerClient.js";

await runTool(() => overrideFeature(process.argv.slice(2)));
