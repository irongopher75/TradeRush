import type { Company } from "@trade-rush/shared";

/** The six listed companies, as seeded before the event. */
export const COMPANIES: Omit<Company, "id">[] = [
  { symbol: "NEXO", name: "Nexora", sector: "Technology", risk: "high", openingPrice: 200, profile: "Builds cloud software for businesses." },
  { symbol: "APEX", name: "Apex", sector: "Banking", risk: "medium", openingPrice: 180, profile: "Lends to households and small firms." },
  { symbol: "SOLS", name: "Solstice", sector: "Energy", risk: "high", openingPrice: 150, profile: "Runs solar and wind farms." },
  { symbol: "MEDI", name: "Medivanta", sector: "Healthcare", risk: "low", openingPrice: 220, profile: "Runs hospitals and testing labs." },
  { symbol: "VOLT", name: "Volt", sector: "Automotive", risk: "medium", openingPrice: 160, profile: "Makes electric scooters and cars." },
  { symbol: "CRST", name: "Crest", sector: "Real Estate", risk: "low", openingPrice: 90, profile: "Builds and rents offices and homes." },
];
