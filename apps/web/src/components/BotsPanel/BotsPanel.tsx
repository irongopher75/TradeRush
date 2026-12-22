import type { BotRow } from "@trade-rush/shared";
import { Badge, Card, placeholder, spokenLoading } from "@trade-rush/ui";
import { formatMoney, formatShares, formatTime } from "../../lib/format";
import ledger from "../../styles/ledger.module.css";
import styles from "./BotsPanel.module.css";

export interface BotsPanelProps {
  /** Null until the first snapshot; empty until the market opens and the bots are created. */
  bots: BotRow[] | null;
  /** Whether the organizer's switch has the bots on. */
  botsOn: boolean;
  /** False while offline: the figures shown are the last ones received. */
  live: boolean;
}

const TITLES = ["Net value", "Cash", "Shares held", "Open orders", "Orders placed", "Failed ticks", "Last order"];

function Row({ bot, botsOn }: { bot: BotRow; botsOn: boolean }) {
  const shares = Object.values(bot.holdings).reduce((sum, quantity) => sum + quantity, 0);
  return (
    <tr role="row">
      <th role="rowheader" scope="row">
        <span className={styles.bot}>
          <span>{bot.name}</span>
          <Badge tone={botsOn ? "neutral" : "warn"}>{botsOn ? "On" : "Off"}</Badge>
        </span>
      </th>
      <td role="cell" data-label="Net value">
        <span data-figure>{formatMoney(bot.netValue)}</span>
      </td>
      <td role="cell" data-label="Cash">
        <span data-figure>{formatMoney(bot.cash)}</span>
      </td>
      <td role="cell" data-label="Shares held">
        <span data-figure>{formatShares(shares)}</span>
      </td>
      <td role="cell" data-label="Open orders">
        <span data-figure>{formatShares(bot.openOrders)}</span>
      </td>
      <td role="cell" data-label="Orders placed">
        <span data-figure>{formatShares(bot.ordersPlaced)}</span>
      </td>
      <td role="cell" data-label="Failed ticks">
        {bot.failedTicks > 0 ? <Badge tone="warn">{formatShares(bot.failedTicks)}</Badge> : <span data-figure>0</span>}
      </td>
      <td role="cell" data-label="Last order" className={ledger.words}>
        {bot.lastAction && bot.lastActionAt !== null ? (
          <span className={styles.last}>
            <span>{bot.lastAction}</span>
            <span className={styles.when} data-figure>
              {formatTime(bot.lastActionAt)}
            </span>
          </span>
        ) : (
          <span className={styles.none}>None yet</span>
        )}
      </td>
    </tr>
  );
}

/** The two market bots, live from the organizer's snapshot. Read-only: the On/Off switch is in the market controls. */
export function BotsPanel({ bots, botsOn, live }: BotsPanelProps) {
  return (
    <Card title="Market bots">
      {!bots && spokenLoading}
      <div className={styles.body} data-live={live}>
        {!live && bots && (
          <p className={styles.stale}>Offline. These are the last figures received; they will update when you reconnect.</p>
        )}
        {bots?.length === 0 ? (
          <p className={ledger.empty}>The bots appear here once the market is opened.</p>
        ) : (
          <table role="table" aria-label="Market bots" aria-busy={!bots} className={ledger.table}>
            <thead role="rowgroup">
              <tr role="row">
                {["Bot", ...TITLES].map((title) => (
                  <th key={title} role="columnheader" scope="col" className={title === "Last order" ? ledger.words : undefined}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {bots
                ? bots.map((bot) => <Row key={bot.kind} bot={bot} botsOn={botsOn} />)
                : [0, 1].map((index) => (
                    <tr key={index} role="row">
                      <th role="rowheader" scope="row">
                        {placeholder}
                      </th>
                      {TITLES.map((title) => (
                        <td key={title} role="cell" data-label={title}>
                          {placeholder}
                        </td>
                      ))}
                    </tr>
                  ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}
