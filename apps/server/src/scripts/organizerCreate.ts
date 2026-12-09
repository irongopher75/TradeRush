import { prisma } from "../db/client.js";
import { env } from "../config/env.js";
import * as marketRepo from "../db/repositories/marketRepo.js";
import * as stockRepo from "../db/repositories/stockRepo.js";
import { AuthError, AuthService } from "../services/authService.js";
import { EntityService } from "../services/entityService.js";
import { ask } from "./prompt.js";

const [name] = process.argv.slice(2);
const auth = new AuthService({
  entities: new EntityService(),
  secret: env.jwtSecret,
  isRegistrationOpen: async () => !(await marketRepo.readTradingOpen()),
  listCompanies: stockRepo.findAll,
});

try {
  if (!name) throw new AuthError(400, 'Usage: pnpm organizer:create "<name>"');
  const passphrase = await ask("Passphrase: ", true);
  if (passphrase !== (await ask("Again: ", true))) throw new AuthError(400, "The two passphrases differ.");
  await auth.createOrganizer(name, passphrase);
  console.log(`Organizer "${name.trim()}" created.`);
} catch (error) {
  // Only our own refusals are printed in full: a database error could quote the hash.
  console.error(error instanceof AuthError ? error.message : "The organizer could not be created.");
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
