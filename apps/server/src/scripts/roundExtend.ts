import { extendStep, runTool } from "./organizerClient.js";

await runTool(() => extendStep(process.argv.slice(2)));
