/** A failure the participant caused. Only these messages are sent back to them. */
export class OrderRejected extends Error {
  override name = "OrderRejected";
}

/** Money as these messages show it: Indian grouping with paise, e.g. 1,00,000.00. */
export function money(amount: number): string {
  return amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
