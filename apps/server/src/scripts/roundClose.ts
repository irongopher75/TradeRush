import { closeRound, runTool } from "./organizerClient.js";

await runTool(() => closeRound(process.argv.slice(2)));
