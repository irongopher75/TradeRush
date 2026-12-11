import { runTool, setBots } from "./organizerClient.js";

await runTool(() => setBots(process.argv.slice(2)));
