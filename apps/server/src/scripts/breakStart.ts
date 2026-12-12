import { runTool, setBreak } from "./organizerClient.js";

await runTool(() => setBreak(true, process.argv.slice(2)));
