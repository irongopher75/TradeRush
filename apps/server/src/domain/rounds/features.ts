import { FEATURE_OPENS_IN, type FeatureKey, type RoundStep } from "@trade-rush/shared";

type Session = 1 | 2 | 3;

const ORDER = Object.keys(FEATURE_OPENS_IN) as FeatureKey[];

export const unlockSession = (feature: FeatureKey): 2 | 3 => FEATURE_OPENS_IN[feature];

/** What the clock alone has opened in this session (none before the round starts). */
export const featuresFor = (session: Session | null): FeatureKey[] =>
  session === null ? [] : ORDER.filter((feature) => FEATURE_OPENS_IN[feature] <= session);

/** Open by the session table, or opened by hand through an override. */
export const isUnlocked = (feature: FeatureKey, session: Session | null, overrides: ReadonlySet<FeatureKey>): boolean =>
  overrides.has(feature) || featuresFor(session).includes(feature);

/** The interest prompt is raised at each break of the last session. */
export const interestDueAt = (step: RoundStep): boolean => step.kind === "break" && step.session === 3;
