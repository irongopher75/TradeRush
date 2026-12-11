import { resumeMarket, runTool } from "./organizerClient.js";

await runTool(() => resumeMarket(process.argv.slice(2)));
