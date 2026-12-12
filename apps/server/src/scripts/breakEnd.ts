import { runTool, setBreak } from "./organizerClient.js";

await runTool(() => setBreak(false, process.argv.slice(2)));
