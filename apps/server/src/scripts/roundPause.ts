import { roundControl, runTool } from "./organizerClient.js";

await runTool(() => roundControl("pause", process.argv.slice(2)));
