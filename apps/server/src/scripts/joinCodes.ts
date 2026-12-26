import { prisma } from "../db/client.js";
import { countJoinCodes, createJoinCodes, printable } from "../services/joinCodes.js";

const [count] = process.argv.slice(2);

try {
  // The codes alone go to stdout, so `> codes.txt` gives a file ready to print.
  if (count !== undefined) for (const code of await createJoinCodes(Number(count))) console.log(printable(code));
  const { total, used } = await countJoinCodes();
  console.error(`${total} join codes exist, ${used} used. For more: pnpm join:codes <how many>`);
} catch (error) {
  console.error(error instanceof RangeError ? error.message : "The join codes could not be made. Is the database reachable, and its migrations applied?");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
