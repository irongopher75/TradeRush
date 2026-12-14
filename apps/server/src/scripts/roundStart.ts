import { roundControl, runTool } from "./organizerClient.js";

await runTool(() => roundControl("start", process.argv.slice(2)));
