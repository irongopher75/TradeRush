export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit";
export type OrderStatus = "open" | "partial" | "filled" | "cancelled";

export type Risk = "low" | "medium" | "high";

export interface Company {
  id: string;
  symbol: string;
  name: string;
  sector: string;
  risk: Risk;
  profile: string;
  openingPrice: number;
}

export type Role = "participant" | "bank" | "regulator" | "bigscreen" | "admin";

export interface AuthRequest {
  teamName: string;
  pin: string;
}

export interface RegisterRequest extends AuthRequest {
  joinCode: string;
}

export interface Session {
  token: string;
  teamName: string;
  role: Role;
}

export interface NameStatus {
  taken: boolean;
  registrationOpen: boolean;
  /** True when registration is closed only because the organizer paused it. */
  registrationPaused?: boolean;
}

/** What a session token says about its holder. */
export interface TokenClaims {
  /** Absent for an organizer, who has no entity. */
  entityId?: string;
  role: Role;
  teamName: string;
}

export interface Order {
  id: string;
  entityId: string;
  stockId: string;
  side: OrderSide;
  type: OrderType;
  /** Required for limit orders, ignored for market orders. */
  price?: number;
  quantity: number;
  filledQuantity: number;
  status: OrderStatus;
  createdAt: number;
}

export interface Trade {
  id: string;
  stockId: string;
  buyOrderId: string;
  sellOrderId: string;
  price: number;
  quantity: number;
  executedAt: number;
}

export interface OrderBook {
  stockId: string;
  bids: Order[];
  asks: Order[];
}

export interface Portfolio {
  id: string;
  cash: number;
  holdings: Record<string, number>;
  /** Average price paid per share by stockId, 4 decimals. 0 when nothing is held. */
  averageCost: Record<string, number>;
  /** Margin loan balance, never negative. */
  debt: number;
}

export interface PriceLevel {
  price: number;
  /** Unfilled shares at this price, from every order there. */
  quantity: number;
}

/** What participants see of a book: totals by price, best first, with no owners. */
export interface BookSnapshot {
  stockId: string;
  bids: PriceLevel[];
  asks: PriceLevel[];
}

/** A portfolio plus what its open orders have not already committed. */
export interface PortfolioSnapshot extends Portfolio {
  availableCash: number;
  availableHoldings: Record<string, number>;
  /**
   * By stockId, about how many ms until this entity's last order touching it is saved. Only
   * stocks with something unsaved appear.
   */
  saving: Record<string, number>;
  risk: RiskSnapshot;
}

export interface RiskSnapshot {
  marginOn: boolean;
  /** (cash + long value) / (debt + short value); null when nothing is borrowed or short. */
  ratio: number | null;
  loanLimit: number;
  /** max(0, loanLimit - debt) */
  borrowable: number;
  shortLimit: number;
  /** Counts resting sells, never below 0. */
  shortAllowance: number;
  inCall: boolean;
  /** Shares still buyable under the float cap, by stock id. A stock that is absent has no limit. */
  buyRoom: Record<string, number>;
}

export type HaltReason = "breaker" | "manual";

export interface Halt {
  stockId: string;
  /** ms epoch, server clock; null = until an organizer resumes */
  until: number | null;
  reason: HaltReason;
}

export interface HaltsSnapshot {
  halts: Halt[];
  serverNow: number;
}

export interface HaltUpdate {
  stockId: string;
  halt: Halt | null;
  serverNow: number;
}

export interface LoanPayload {
  /** 1 to 64 characters, made once per request: a resend with the same id is answered, not applied again. */
  requestId: string;
  amount: number;
}

/** `amount`: what was actually borrowed or repaid. */
export type BankResult = { ok: true; amount: number } | { ok: false; error: string; code?: "rate_limited" };

export type BankAck = (result: BankResult) => void;

export interface ForcedFill {
  stockId: string;
  quantity: number;
  amount: number;
}

export interface MarginCallNotice {
  id: string;
  at: number;
  repaid: number;
  sold: ForcedFill[];
  covered: ForcedFill[];
  ratioBefore: number;
  ratioAfter: number | null;
  finished: boolean;
}

export interface SubmitOrderPayload {
  stockId: string;
  side: OrderSide;
  type: OrderType;
  price?: number;
  quantity: number;
}

export interface CancelOrderPayload {
  stockId: string;
  orderId: string;
}

/** `code` is set only for a refusal a script may want to act on without reading the words. */
export type OrderResult = { ok: true; order: Order } | { ok: false; error: string; code?: "rate_limited" };

export type OrderAck = (response: OrderResult) => void;

/** "market": halts, resumes, the bot notice. */
export type FeedType = "news" | "rumour" | "dividend" | "market";

export interface FeedItem {
  id: string;
  type: FeedType;
  stockId?: string;
  headline: string;
  body?: string;
  /** rupees per share, dividends only */
  perShare?: number;
  postedAt: number;
}

export interface PostFeedPayload {
  requestId: string;
  stockId?: string;
  headline: string;
  body?: string;
}

export interface DividendPayload {
  requestId: string;
  stockId: string;
  perShare: number;
  preview?: boolean;
}

export interface DividendPreview {
  holders: number;
  shares: number;
  total: number;
  shorts: number;
  charged: number;
}

export interface DividendReceipt {
  itemId: string;
  stockId: string;
  /** Negative when a short paid it. */
  amount: number;
}

export interface OrganizerRequest {
  name: string;
  passphrase: string;
}

export interface MarginSwitchPayload {
  requestId: string;
  on: boolean;
}

export interface RegistrationPayload {
  requestId: string;
  /** False pauses registration, true resumes it. Refused once the market is open. */
  open: boolean;
}

export interface BotsPayload {
  requestId: string;
  on: boolean;
}

export interface HaltPayload {
  requestId: string;
  action: "halt" | "resume";
  /** absent = every company */
  stockId?: string;
  minutes?: number;
}

export interface InterestPayload {
  requestId: string;
  preview?: boolean;
}

export interface InterestPreview {
  debtors: number;
  total: number;
}

export type AdminResult =
  | { ok: true; item: FeedItem }
  | { ok: true; preview: DividendPreview }
  | { ok: true; done: string }
  | { ok: true; interest: InterestPreview }
  | { ok: false; error: string };

export type AdminAck = (response: AdminResult) => void;

export interface GroupMember {
  name: string;
  /** Fraction of the group's net value this team brought, 0 to 1. */
  share: number;
}

export interface GroupInvite {
  id: string;
  from: string;
  /** Members the group would have after joining. */
  size: number;
}

/** A team on its own has no members, is its own captain, and may trade. */
export interface GroupState {
  onBreak: boolean;
  captain: string;
  isCaptain: boolean;
  members: GroupMember[];
  invites: GroupInvite[];
}

export interface GroupInvitePayload {
  teamName: string;
}

export interface GroupRespondPayload {
  inviteId: string;
  accept: boolean;
}

export interface GroupSplitPayload {
  requestId: string;
}

export type GroupResult = { ok: true; done: string } | { ok: false; error: string; code?: "rate_limited" };
export type GroupAck = (response: GroupResult) => void;

export interface BreakPayload {
  requestId: string;
  on: boolean;
}

export interface AdminSuspendPayload {
  requestId: string;
  teamName: string;
  /** Must be SUSPEND_WORD. */
  word: string;
}

export interface AdminReinstatePayload {
  requestId: string;
  teamName: string;
}

export interface AdminSplitPayload {
  requestId: string;
  teamName: string;
}

export interface OpenPayload {
  requestId: string;
}

/** One participant team as the organizer sees it. A group member shows its group and whether it leads. */
export interface TeamRow {
  /** From 1; teams with the same net value share one. */
  rank: number;
  entityId: string;
  name: string;
  /** What the team owns: in a group, its share of the group's. So too `cash` and `debt`. */
  netValue: number;
  cash: number;
  debt: number;
  /** null when nothing is borrowed or short. */
  ratio: number | null;
  inCall: boolean;
  group: string | null;
  /** The whole group's net value; null when the team is on its own. */
  groupValue: number | null;
  captain: boolean;
  /** Suspended by the organizer: cannot log in or trade until reinstated. */
  suspended: boolean;
}

/** The standings as the closing bell left them. */
export interface FinalStandings {
  at: number;
  teams: TeamRow[];
}

/** One market bot as the organizer sees it: what it holds and how it has been trading. */
export interface BotRow {
  kind: "momentum" | "contrarian";
  name: string;
  cash: number;
  /** Cash plus holdings at the last prices. */
  netValue: number;
  holdings: Record<string, number>;
  openOrders: number;
  /** Orders accepted since the server started. */
  ordersPlaced: number;
  /** Ticks that failed with an unexpected error since the server started. */
  failedTicks: number;
  /** When it last placed an order, or null. */
  lastActionAt: number | null;
  /** The last order, for example "buy 5 ACME at 120". */
  lastAction: string | null;
}

export interface OrganizerState {
  tradingOpen: boolean;
  onBreak: boolean;
  marginOn: boolean;
  botsOn: boolean;
  /** New teams can register: the market is not open and the organizer has not paused registration. */
  registrationOpen: boolean;
  /** Changes held in memory and not yet saved to the database. */
  unsaved: number;
  /** Empty until the market opens and the bots are created. */
  bots: BotRow[];
  halts: HaltsSnapshot;
  /** Highest net value first. */
  teams: TeamRow[];
  groups: { captain: string; members: string[] }[];
  round: RoundState;
  /** Taken once, at the closing bell; null before it. */
  result: FinalStandings | null;
}

export type RoundStepKind = "block" | "break" | "intermission" | "closing";
/** Features that open by session. Plain news is always open and is not a key. */
export type FeatureKey = "rumours" | "dividends" | "loans" | "shorting" | "mergers";

export interface RoundStep {
  kind: RoundStepKind;
  session: 1 | 2 | 3;
  block?: 1 | 2 | 3;
  /** Generic ("Session 2, block 1"); a session theme is never part of it. */
  label: string;
  durationMs: number;
  /** Absolute end time once the step is running. */
  endsAtMs?: number;
}

export interface RoundState {
  phase: "waiting" | "running" | "paused" | "ended";
  stepIndex: number;
  step: RoundStep | null;
  next: RoundStep | null;
  remainingMs: number;
  session: 1 | 2 | 3 | null;
  unlocked: FeatureKey[];
  /** True during a session 3 break: the organizer should run the interest preview. */
  interestDue: boolean;
  overrideAllowed: boolean;
}

/** What every socket sees of the round. */
export interface RoundBroadcast {
  phase: RoundState["phase"];
  label: string;
  remainingMs: number;
  session: RoundState["session"];
  unlocked: FeatureKey[];
}

export interface RoundStartPayload {
  requestId: string;
}
export type RoundPausePayload = RoundStartPayload;
export type RoundResumePayload = RoundStartPayload;

export interface RoundSkipPayload {
  requestId: string;
  /** Must be SKIP_WORD. */
  word: string;
}

export interface RoundBackPayload {
  requestId: string;
  /** Must be BACK_WORD. */
  word: string;
}

export interface RoundRestartPayload {
  requestId: string;
  /** Must be RESTART_WORD. */
  word: string;
  /** The session to restart; 0 is the whole event. */
  session: number;
}

export interface RoundExtendPayload {
  requestId: string;
  minutes: number;
}

export interface RoundOverridePayload {
  requestId: string;
  feature: FeatureKey;
  on: boolean;
  /** Must be OVERRIDE_WORD. */
  word: string;
}

export interface RoundClosePayload {
  requestId: string;
  /** Must be CLOSE_WORD. */
  word: string;
}

export interface RoundEndSessionPayload {
  requestId: string;
  /** Must be END_SESSION_WORD. */
  word: string;
}

export interface ClientToServerEvents {
  "stock:subscribe": (stockId: string) => void;
  "stock:unsubscribe": (stockId: string) => void;
  "order:submit": (payload: SubmitOrderPayload, ack: OrderAck) => void;
  "order:cancel": (payload: CancelOrderPayload, ack: OrderAck) => void;
  "admin:news": (payload: PostFeedPayload, ack: AdminAck) => void;
  "admin:rumour": (payload: PostFeedPayload, ack: AdminAck) => void;
  "admin:dividend": (payload: DividendPayload, ack: AdminAck) => void;
  "loan:borrow": (payload: LoanPayload, ack: BankAck) => void;
  "loan:repay": (payload: LoanPayload, ack: BankAck) => void;
  "admin:margin": (payload: MarginSwitchPayload, ack: AdminAck) => void;
  "admin:halt": (payload: HaltPayload, ack: AdminAck) => void;
  "admin:bots": (payload: BotsPayload, ack: AdminAck) => void;
  "admin:registration": (payload: RegistrationPayload, ack: AdminAck) => void;
  "admin:interest": (payload: InterestPayload, ack: AdminAck) => void;
  "admin:open": (payload: OpenPayload, ack: AdminAck) => void;
  "admin:break": (payload: BreakPayload, ack: AdminAck) => void;
  "admin:split": (payload: AdminSplitPayload, ack: AdminAck) => void;
  "admin:suspend": (payload: AdminSuspendPayload, ack: AdminAck) => void;
  "admin:reinstate": (payload: AdminReinstatePayload, ack: AdminAck) => void;
  "round:start": (payload: RoundStartPayload, ack: AdminAck) => void;
  "round:pause": (payload: RoundPausePayload, ack: AdminAck) => void;
  "round:resume": (payload: RoundResumePayload, ack: AdminAck) => void;
  "round:skip": (payload: RoundSkipPayload, ack: AdminAck) => void;
  "round:back": (payload: RoundBackPayload, ack: AdminAck) => void;
  "round:restart": (payload: RoundRestartPayload, ack: AdminAck) => void;
  "round:extend": (payload: RoundExtendPayload, ack: AdminAck) => void;
  "round:override": (payload: RoundOverridePayload, ack: AdminAck) => void;
  "round:close": (payload: RoundClosePayload, ack: AdminAck) => void;
  "round:endSession": (payload: RoundEndSessionPayload, ack: AdminAck) => void;
  "group:invite": (payload: GroupInvitePayload, ack: GroupAck) => void;
  "group:respond": (payload: GroupRespondPayload, ack: GroupAck) => void;
  "group:split": (payload: GroupSplitPayload, ack: GroupAck) => void;
}

export interface ServerToClientEvents {
  "market:status": (status: { tradingOpen: boolean }) => void;
  /** How many restarts there have been; a screen that sees it change reads everything again. */
  "market:epoch": (epoch: number) => void;
  "portfolio:update": (portfolio: PortfolioSnapshot) => void;
  "orders:open": (orders: Order[]) => void;
  "book:update": (book: BookSnapshot) => void;
  "trades:recent": (payload: { stockId: string; trades: Trade[] }) => void;
  "trade:executed": (trade: Trade) => void;
  /** Oldest first. */
  "feed:recent": (items: FeedItem[]) => void;
  "feed:item": (item: FeedItem) => void;
  "dividend:received": (receipt: DividendReceipt) => void;
  "halts:recent": (snapshot: HaltsSnapshot) => void;
  "halt:update": (update: HaltUpdate) => void;
  "margin:call": (notice: MarginCallNotice) => void;
  /** Oldest first. */
  "margin:recent": (notices: MarginCallNotice[]) => void;
  "group:state": (state: GroupState) => void;
  /** Another login for this team took over: this connection is closed and does not reconnect. */
  "session:replaced": () => void;
  /** The organizer suspended this team: this connection is closed and does not reconnect. */
  "account:suspended": () => void;
  "round:state": (state: RoundBroadcast) => void;
  /** Organizer sockets only. */
  "admin:state": (state: OrganizerState) => void;
}
