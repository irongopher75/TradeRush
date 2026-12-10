import { postFeed, runTool } from "./organizerClient.js";

await runTool(() => postFeed("admin:news", process.argv.slice(2)));
