import { setMargin, runTool } from "./organizerClient.js";

await runTool(() => setMargin(process.argv.slice(2)));
