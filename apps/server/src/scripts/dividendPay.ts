import { payDividend, runTool } from "./organizerClient.js";

await runTool(() => payDividend(process.argv.slice(2)));
