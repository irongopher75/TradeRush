import { toPaise } from "./calc";

const rupees = { style: "currency", currency: "INR" } as const;
const money = new Intl.NumberFormat("en-IN", rupees);
const signedMoney = new Intl.NumberFormat("en-IN", { ...rupees, signDisplay: "exceptZero" });
const signedPercent = new Intl.NumberFormat("en-IN", {
  style: "percent",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});
const percent = new Intl.NumberFormat("en-IN", {
  style: "percent",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const shares = new Intl.NumberFormat("en-IN");

export const formatMoney = (amount: number): string => money.format(toPaise(amount));

const wholeRupees = new Intl.NumberFormat("en-IN", { ...rupees, maximumFractionDigits: 0 });

/** For prose and big figures: a whole amount without its paise, ₹200 rather than ₹200.00. */
export const formatRupees = (amount: number): string => {
  const paise = toPaise(amount);
  return (Number.isInteger(paise) ? wholeRupees : money).format(paise);
};

/** For changes: +₹20.00, -₹20.00, ₹0.00. */
export const formatSignedMoney = (amount: number): string => signedMoney.format(amount);

/** Takes a fraction: 0.1 reads +10.00%. */
export const formatSignedPercent = (fraction: number): string => signedPercent.format(fraction);

/** A share of a whole, without a sign: 0.625 reads 62.50%. */
export const formatPercent = (fraction: number): string => percent.format(fraction);

export const formatShares = (quantity: number): string => shares.format(quantity);

/** A margin ratio: 1.62×. */
export const formatRatio = (ratio: number): string => `${ratio.toFixed(2)}×`;

/** Time left as m:ss, a part second counted as a whole one, never below 0:00. */
export const formatCountdown = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const clock =new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** A time of day in the viewer's time zone, 24-hour: 09:05. */
export const formatTime = (ms: number): string => clock.format(ms);
