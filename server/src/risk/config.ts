/** The desk's risk limits. Changing a number here changes what may be traded. */
export interface RiskConfig {
  /** Largest weight one stock may have, in percent of account equity. */
  maxPositionPct: number;
  /** Largest combined weight of one sector, in percent of equity. */
  maxSectorPct: number;
  /** Most stocks held at once. */
  maxOpenPositions: number;
  /** No new buys once the account is down this much on the day, in percent. */
  maxDailyDrawdownPct: number;
  /** No new buys this many calendar days or fewer before the company reports earnings. */
  earningsBlackoutDays: number;
  /** Veto a buy when the earnings date cannot be found, instead of warning. */
  requireEarningsDate: boolean;
  /** Two stocks whose daily returns correlate at or above this count as one bet. */
  maxCorrelation: number;
  /** Largest combined weight of a stock and the holdings it correlates with, in percent. */
  maxCorrelatedPct: number;
  /** Lowest share price the desk buys, in dollars. */
  minPrice: number;
  /** Lowest average daily traded value the desk buys, in dollars. */
  minAvgDollarVolume: number;
}

export const RISK: RiskConfig = {
  maxPositionPct: 5,
  maxSectorPct: 25,
  maxOpenPositions: 15,
  maxDailyDrawdownPct: 2,
  earningsBlackoutDays: 3,
  requireEarningsDate: false,
  maxCorrelation: 0.8,
  maxCorrelatedPct: 10,
  minPrice: 5,
  minAvgDollarVolume: 5_000_000,
};
