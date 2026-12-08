import { env } from "../config/env.js";
import { prisma } from "../db/client.js";
import * as marketRepo from "../db/repositories/marketRepo.js";
import * as stockRepo from "../db/repositories/stockRepo.js";
import { AuthError, AuthService } from "../services/authService.js";
import { EntityService } from "../services/entityService.js";

const [teamName, pin] = process.argv.slice(2);
const auth = new AuthService({
  entities: new EntityService(),
  secret: env.jwtSecret,
  isRegistrationOpen: async () => !(await marketRepo.readTradingOpen()),
  listCompanies: stockRepo.findAll,
});

try {
  if (!teamName || !pin) throw new AuthError(400, 'Usage: pnpm team:reset-pin "<team name>" <new PIN>');
  await auth.resetPin(teamName, pin);
  console.log(`PIN reset for "${teamName.trim()}".`);
} catch (error) {
  // Only our own refusals are printed in full: a database error could quote the hash.
  console.error(error instanceof AuthError ? error.message : "The PIN could not be reset.");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
