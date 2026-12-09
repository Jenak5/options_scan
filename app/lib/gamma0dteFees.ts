/**
 * Tastytrade fees for the Gamma 0DTE paper book. Paper only. No orders.
 *
 * Schedule fetched 2026-12-07.
 * - https://assets.contentstack.io/v3/assets/blt7dc2e3d4a7071563/blt2b752fef372188fe/commissions-and-fees
 * - https://support.tastytrade.com/support/s/solutions/articles/43000521134
 * - https://tastytrade.com/pricing/
 * - https://support.tastytrade.com/support/s/solutions/articles/43000435233
 *
 * SPX open 1.72 = 1.00 commission + 0.10 clearing + 0.02 ORF + 0.60 Cboe index fee.
 * SPX close 0.72 = 0 + 0.10 + 0.02 + 0.60. Commission is opening only. No per-leg cap.
 * One SPX contract round trip is 2.44 before SEC and TAF. A recorded spread is two of those.
 * QQQ, SPY, and TQQQ open 1.12 = 1.00 commission + 0.10 + 0.02, close 0.12.
 * Opening commission is capped at $10 per leg. One equity contract round trip
 * is 1.24 before the cap, SEC, and TAF. SPY and TQQQ use this equity schedule.
 * The calls book and the AVWAP book stay on their own $0.65 fee.
 */

export const GAMMA_FEES = {
  SPX: {
    openPerContract: 1.72,
    closePerContract: 0.72,
    commissionOpen: 1,
    clearingPerSide: 0.1,
    orfPerSide: 0.02,
    cboePerSide: 0.6,
  },
  QQQ: {
    openCommission: 1.0,
    commissionCapPerLeg: 10.0,
    openOtherPerContract: 0.12,
    closePerContract: 0.12,
    clearingPerSide: 0.1,
    orfPerSide: 0.02,
  },
  secPerDollar: 0.0000206,
  tafPerContractSold: 0.00329,
  tafStartsOn: "2027-01-01",
  scheduleFetched: "2026-12-07",
} as const;

/**
 * TODO: Tastytrade's Cboe table lists symbol SPX at $0.60. It does not name the SPXW root.
 * SPXW uses that SPX rate until an order review shows a different fee.
 */
export const TODO_SPXW_CBOE_FEE_UNVERIFIED = true;

/**
 * TODO: The published ORF is $0.02 per contract, a rounded figure.
 * A higher unrounded rate is not confirmed, so the book uses $0.02.
 */
export const TODO_ORF_RATE_ROUNDED = true;

/**
 * TODO: The SEC fee on broad-based index option sales is charged because the
 * published SPX spread example charges it and the footnote says "an equity or an option".
 * Confirmed on the worked example, not on a separate index-only line.
 */
export const TODO_SEC_ON_INDEX_SALES = true;

export type FeeProduct = "index" | "equity";

export interface SpreadFeeInput {
  product: FeeProduct;
  contracts: number;
  /** New York session date. TAF is $0 before GAMMA_FEES.tafStartsOn. */
  sessionDate: string;
  /** Premium of the short leg sold to open, the bid. */
  openSalePremium: number;
  /** Premium of the long leg sold to close, the bid. */
  closeSalePremium: number;
}

export interface SpreadFeeBreakdown {
  /** Unrounded sum. P&L subtracts this. */
  exact: number;
  /** Nearest cent, for the page and the stored trade. */
  dollars: number;
  /** Commission, clearing, ORF, and the Cboe fee. No SEC and no TAF. */
  fixed: number;
  sec: number;
  taf: number;
}

export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Math.round(value * 100) / 100;
}

export interface SingleLegFeeInput {
  product: FeeProduct;
  contracts: number;
  /** New York session date. TAF is $0 before GAMMA_FEES.tafStartsOn. */
  sessionDate: string;
  /** Premium of the long option sold to close, the bid. */
  closeSalePremium: number;
}

export interface SingleLegFeeComponents {
  /** Opening commission. The close has none. */
  commission: number;
  /** Clearing on the open and the close. */
  clearing: number;
  /** ORF on the open and the close. */
  orf: number;
  /** Cboe index fee on the open and the close. Zero for QQQ. */
  cboe: number;
  /** Fixed round trip for one contract, before SEC and TAF. */
  roundTrip: number;
  /** QQQ opening commission cap for the one leg. Null for SPX. */
  commissionCap: number | null;
}

/** Fixed fees for one long contract, open and close, before SEC and TAF. */
export function singleLegFixedFees(product: FeeProduct, contracts: number): number | null {
  if (!Number.isInteger(contracts) || contracts < 1) return null;
  if (product === "index") {
    return (GAMMA_FEES.SPX.openPerContract + GAMMA_FEES.SPX.closePerContract) * contracts;
  }
  if (product === "equity") {
    const commission = Math.min(
      GAMMA_FEES.QQQ.openCommission * contracts,
      GAMMA_FEES.QQQ.commissionCapPerLeg,
    );
    const other = (GAMMA_FEES.QQQ.openOtherPerContract + GAMMA_FEES.QQQ.closePerContract) * contracts;
    return commission + other;
  }
  return null;
}

/**
 * All-in fees for one long option. The only sale is the close.
 * FINRA TAF is charged on that sale on or after 2027-01-01.
 */
export function singleLegFees(input: SingleLegFeeInput): SpreadFeeBreakdown | null {
  const fixed = singleLegFixedFees(input.product, input.contracts);
  if (fixed == null) return null;
  if (!Number.isFinite(input.closeSalePremium) || input.closeSalePremium < 0) return null;
  const sec = GAMMA_FEES.secPerDollar * 100 * input.contracts * input.closeSalePremium;
  const taf = input.sessionDate >= GAMMA_FEES.tafStartsOn
    ? GAMMA_FEES.tafPerContractSold * input.contracts
    : 0;
  const exact = fixed + sec + taf;
  return { exact, dollars: roundCents(exact), fixed, sec, taf };
}

/** Published pieces of the one-contract fixed round trip. SEC and TAF are separate. */
export function singleLegFeeComponents(product: FeeProduct): SingleLegFeeComponents | null {
  if (product === "index") {
    const commission = GAMMA_FEES.SPX.commissionOpen;
    const clearing = GAMMA_FEES.SPX.clearingPerSide * 2;
    const orf = GAMMA_FEES.SPX.orfPerSide * 2;
    const cboe = GAMMA_FEES.SPX.cboePerSide * 2;
    return { commission, clearing, orf, cboe, roundTrip: commission + clearing + orf + cboe, commissionCap: null };
  }
  if (product === "equity") {
    const commission = GAMMA_FEES.QQQ.openCommission;
    const clearing = GAMMA_FEES.QQQ.clearingPerSide * 2;
    const orf = GAMMA_FEES.QQQ.orfPerSide * 2;
    return {
      commission,
      clearing,
      orf,
      cboe: 0,
      roundTrip: commission + clearing + orf,
      commissionCap: GAMMA_FEES.QQQ.commissionCapPerLeg,
    };
  }
  return null;
}

/** Fixed fees for one spread (two legs) of `contracts`, before SEC and TAF. */
export function spreadFixedFees(product: FeeProduct, contracts: number): number | null {
  if (!Number.isInteger(contracts) || contracts < 1) return null;
  if (product === "index") {
    const per = GAMMA_FEES.SPX.openPerContract + GAMMA_FEES.SPX.closePerContract;
    return per * 2 * contracts;
  }
  if (product === "equity") {
    const commission = Math.min(
      GAMMA_FEES.QQQ.openCommission * contracts,
      GAMMA_FEES.QQQ.commissionCapPerLeg,
    ) * 2;
    const other = (GAMMA_FEES.QQQ.openOtherPerContract + GAMMA_FEES.QQQ.closePerContract) * contracts * 2;
    return commission + other;
  }
  return null;
}

/**
 * All-in debit-spread fees. Two sale legs: the short leg at entry and the long leg at exit.
 * FINRA TAF is charged on those sales only on or after 2027-01-01.
 */
export function spreadFees(input: SpreadFeeInput): SpreadFeeBreakdown | null {
  const fixed = spreadFixedFees(input.product, input.contracts);
  if (fixed == null) return null;
  if (!Number.isFinite(input.openSalePremium) || input.openSalePremium < 0) return null;
  if (!Number.isFinite(input.closeSalePremium) || input.closeSalePremium < 0) return null;
  const sec = GAMMA_FEES.secPerDollar * 100 * input.contracts * (input.openSalePremium + input.closeSalePremium);
  const taf = input.sessionDate >= GAMMA_FEES.tafStartsOn
    ? GAMMA_FEES.tafPerContractSold * input.contracts * 2
    : 0;
  const exact = fixed + sec + taf;
  return { exact, dollars: roundCents(exact), fixed, sec, taf };
}
