import { roundControl, runTool } from "./organizerClient.js";

await runTool(() => roundControl("resume", process.argv.slice(2)));
