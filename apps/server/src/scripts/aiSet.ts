import { setAi, runTool } from "./organizerClient.js";

await runTool(() => setAi(process.argv.slice(2)));
