/**
 * Auto Loan Calculator Logic
 * Factors in Ontario-specific taxes (HST 13%), OMVIC fees, lender admin fees, and dealer admin fees.
 * Financing rules sourced from Canadian lender guidelines. Rates, terms and conditions last
 * re-checked 2026-11-15 against current lender rate sheets and booking guides (effective Mar-Nov 2026)
 * and the 20 most recent funded contracts.
 */

import {
  availableDesjardinsRates,
  desjardinsReserveFor,
  desjardinsMaxTerm,
  desjardinsFloorApr,
  type AvailableRate,
} from './desjardins';

export interface AmortizationPeriod {
  period: number;
  payment: number;
  principal: number;
  interest: number;
  balance: number;
  extraPayment?: number;
}

export type VehicleCondition = 'new' | 'used';

export interface CalculationInput {
  vehicleYear: number;
  vehiclePrice: number;
  tradeInValue: number;
  lienAmount: number;
  downPayment: number;
  apr: number;
  termMonths: number;
  licensingFee: number;
  provinceCode?: string;
  vehicleCondition?: VehicleCondition;
  lenderAdminFee?: number;
  dealerAdminFee?: number;
  ppsaFee?: number;
  warranty?: number;
  safetyCertification?: number;
  otherFees?: number;
  /** Optional insurance products (GAP / Life / A&H) financed on the deal */
  insuranceProducts?: number;
}

export interface CalculationResult {
  loanPrincipal: number;
  monthlyPayment: number;
  biWeeklyPayment: number;
  totalInterest: number;
  totalCost: number;
  hst: number; // total combined tax
  gst?: number;
  pst?: number;
  luxuryTax?: number; // Federal luxury tax
  maxTermAllowed: number;
  minApr: number;
  minDownPaymentRequired: number;
  licensingFee: number;
  isBankFinancable: boolean;
  financingTier: FinancingTier;
  schedule: AmortizationPeriod[];
  maxVehiclePrice: number;
  financedNegativeEquity: number;
  excessNegativeEquity: number;
  provinceCode?: string;
  regulatingFee?: number;
  regulatingFeeName?: string;
  lenderAdminFee: number;
  /**
   * The part of the lender admin fee this tier's lenders add (TIER_LENDER_FEE). The calculator does
   * not add it: the reducer keeps it inside the lenderAdminFee input, so the field shows the total.
   */
  tierLenderFee: number;
  dealerAdminFee: number;
  ppsaFee: number;
  warranty: number;
  safetyCertification: number;
  otherFees: number;
  /** Insurance products financed on the deal (GAP / Life / A&H) */
  insuranceProducts: number;
  /** Tax on insurance premiums: 0 everywhere except QC (9% QST) */
  insuranceTax: number;
  /** Desjardins rates the sheet backs with a reserve at this amount/year/term */
  availableAprs: AvailableRate[];
  /** Reserve % for the chosen APR, or null when it has no reserve / is off-sheet */
  desjardinsReservePct: number | null;
  /** Desjardins sheet amortization cap for this year (0 = Desjardins not applicable) */
  desjardinsMaxTerm: number;
  /** Longest term a prime lender finances for this year; the slider can go past it to maxTermAllowed */
  primeMaxTerm: number;
  /** Lowest prime rate for this deal; the rate field defaults to 1% above it */
  primeFloorApr: number;
  /** Rate the field starts at: prime floor + 1%, or past the prime term the lowest subprime rate booking it */
  defaultApr: number;
}

/** Rounds a dollar amount to the nearest cent. */
const toCents = (amount: number): number => Math.round(amount * 100) / 100;

const NEGATIVE_EQUITY_CAP = 0.40; // Max % of vehicle price that can be rolled in as negative equity

/**
 * PPSA / government security-registration fee, financed on every contract reviewed.
 * $99 is the market average for prime and subprime lenders (owner, 2026-12-01); 2026 contracts
 * ranged $32-$99. Override per deal rather than relying on this default.
 */
const DEFAULT_PPSA_FEE = 99;

export interface ProvinceData {
  code: string;
  name: string;
  taxType: 'HST' | 'GST+PST' | 'GST';
  gstRate: number;
  pstRate: number;
  regulatingFee: number;
  regulatingFeeName: string;
  defaultLicensingFee: number;
}

export const PROVINCES: ProvinceData[] = [
  { code: 'ON', name: 'Ontario', taxType: 'HST', gstRate: 0, pstRate: 0.13, regulatingFee: 22.00, regulatingFeeName: 'OMVIC Fee', defaultLicensingFee: 59 },
  { code: 'QC', name: 'Quebec', taxType: 'GST+PST', gstRate: 0.05, pstRate: 0.09975, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 120 },
  { code: 'BC', name: 'British Columbia', taxType: 'GST+PST', gstRate: 0.05, pstRate: 0.07, regulatingFee: 10.00, regulatingFeeName: 'VSA Levy', defaultLicensingFee: 150 },
  { code: 'AB', name: 'Alberta', taxType: 'GST', gstRate: 0.05, pstRate: 0, regulatingFee: 10.00, regulatingFeeName: 'AMVIC Levy', defaultLicensingFee: 95 },
  { code: 'SK', name: 'Saskatchewan', taxType: 'GST+PST', gstRate: 0.05, pstRate: 0.06, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
  { code: 'MB', name: 'Manitoba', taxType: 'GST+PST', gstRate: 0.05, pstRate: 0.07, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 150 },
  { code: 'NB', name: 'New Brunswick', taxType: 'HST', gstRate: 0, pstRate: 0.15, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
  { code: 'NS', name: 'Nova Scotia', taxType: 'HST', gstRate: 0, pstRate: 0.14, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 150 },
  { code: 'PE', name: 'Prince Edward Island', taxType: 'HST', gstRate: 0, pstRate: 0.15, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
  { code: 'NL', name: 'Newfoundland and Labrador', taxType: 'HST', gstRate: 0, pstRate: 0.15, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 180 },
  { code: 'YT', name: 'Yukon', taxType: 'GST', gstRate: 0.05, pstRate: 0, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
  { code: 'NT', name: 'Northwest Territories', taxType: 'GST', gstRate: 0.05, pstRate: 0, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
  { code: 'NU', name: 'Nunavut', taxType: 'GST', gstRate: 0.05, pstRate: 0, regulatingFee: 0, regulatingFeeName: '', defaultLicensingFee: 100 },
];

export const getBcPstRate = (price: number): number => {
  if (price < 55000) return 0.07;
  if (price < 56000) return 0.08;
  if (price < 57000) return 0.09;
  if (price < 125000) return 0.10;
  if (price < 150000) return 0.15;
  return 0.20;
};

interface YearRules {
  maxTermAllowed: number;
  minApr: number;
  isBankFinancable: boolean;
  financingTier: string;
  minDownPaymentPct: number;
}

export type FinancingTier = 'Prime' | 'Near-prime' | 'Subprime' | 'Specialty';

/**
 * Tier is a property of the quoted deal, not of the model year alone.
 *
 * - Prime: the term is within what the prime lender (Desjardins, in ON) finances for the year, and
 *   the rate is no higher than the top of its fixed grid, 10.99%.
 * - Subprime: the term goes past the prime limit. Only subprime lenders book that, and their
 *   sheets cap at 84 months (owner, 2026-12-01).
 * - Near-prime: a prime term, but the rate is above 10.99%.
 * - Specialty: years no bank sheet covers.
 */
export const PRIME_APR_CEILING = 10.99;
/** Every subprime sheet on the panel caps here. */
export const SUBPRIME_TERM_CEILING = 84;
/**
 * What near-prime and subprime lenders add to the $2,000 Ontario lender admin fee (owner,
 * 2026-12-01): $2,699 near-prime, $2,799 subprime.
 */
export const TIER_LENDER_FEE: Record<FinancingTier, number> = {
  Prime: 0,
  'Near-prime': 699,
  Subprime: 799,
  Specialty: 0,
};

/** Tier lender fee for a quote; Ontario only, where the $2,000 admin fee it adds to applies. */
export function tierLenderFeeFor(tier: FinancingTier, provinceCode: string | undefined): number {
  return (provinceCode || 'ON') === 'ON' ? TIER_LENDER_FEE[tier] : 0;
}
/** Prime quotes default this far above the prime floor (the owner, 2026-12-01). */
export const PRIME_DEFAULT_MARKUP = 1;

export function financingTierFor(
  apr: number,
  termMonths: number,
  primeMaxTerm: number,
  yearTier: string,
): FinancingTier {
  if (yearTier === 'Specialty') return 'Specialty';
  if (termMonths > primeMaxTerm) return 'Subprime';
  if (apr > PRIME_APR_CEILING) return 'Near-prime';
  return 'Prime';
}

/**
 * Subprime lenders' entry rate and the longest term each books by model year, for the
 * years where that runs past the Desjardins limit. "Entry" is the lowest tier above the prime
 * ceiling: NorthLake's Titanium/Platinum tiers (6.99%/8.99%) are prime credit and are left out.
 * Terms are the best condition grade (low mileage); heavier units book shorter.
 *
 * - Santander Tier 8, 11.49% (Tier program eff. 2025-05-21; booking guide 2026-04)
 * - EdenPark 6 Ride, 11.99% (2026 Ride program eff. 2026-07-01)
 * - NorthLake Gold, 12.99% (program guide 2026-03; booking guide eff. 2026-04-17)
 * - AutoCapital Tier 1, 13.49% (eff. 2026-04-03)
 * Quantifi books 78 months on a 2019 but publishes no rate, so it is not used.
 */
interface SubprimeOffer {
  lender: string;
  apr: number;
  /** Longest term by model year */
  termByYear: Record<number, number>;
}

export const SUBPRIME_OFFERS: SubprimeOffer[] = [
  { lender: 'Santander', apr: 11.49, termByYear: { 2016: 30, 2017: 42, 2018: 54, 2019: 66, 2020: 78 } },
  { lender: 'EdenPark', apr: 11.99, termByYear: { 2016: 36, 2017: 48, 2018: 48, 2019: 72, 2020: 78 } },
  { lender: 'NorthLake', apr: 12.99, termByYear: { 2016: 48, 2017: 60, 2018: 72, 2019: 72, 2020: 72 } },
  { lender: 'AutoCapital', apr: 13.49, termByYear: { 2016: 24, 2017: 36, 2018: 48, 2019: 60, 2020: 78 } },
];

/**
 * 2016 runs to 60 months at 12.9% on the owner's figures (2026-11-16); no sheet on file books a
 * 2016 past NorthLake's 48.
 */
const OWNER_2016_TERM = 60;
const OWNER_2016_APR = 12.9;

/** Longest term any subprime lender books for a model year (0 = no extension past the prime limit). */
export function subprimeMaxTermForYear(vehicleYear: number): number {
  if (vehicleYear === 2016) return OWNER_2016_TERM;
  return Math.max(0, ...SUBPRIME_OFFERS.map((o) => o.termByYear[vehicleYear] ?? 0));
}

/**
 * Lowest subprime entry rate for this year among the lenders that book this term, or null when
 * none does.
 */
export function subprimeAprFor(vehicleYear: number, termMonths: number): number | null {
  const rates = SUBPRIME_OFFERS
    .filter((o) => (o.termByYear[vehicleYear] ?? 0) >= termMonths)
    .map((o) => o.apr);
  if (rates.length > 0) return Math.min(...rates);
  if (vehicleYear === 2016 && termMonths <= OWNER_2016_TERM) return OWNER_2016_APR;
  return null;
}

export interface TermLimits {
  /** Longest term a prime lender writes for the year */
  primeMaxTerm: number;
  /** Longest term on any lender: the slider's end */
  maxTermAllowed: number;
}

/**
 * In ON the prime limit is the Desjardins amortization table, and the term can be extended to the
 * longest subprime term at a subprime lender's rate. Elsewhere (and for years Desjardins does not cover)
 * the panel guideline is the only limit.
 */
export function getTermLimits(
  vehicleYear: number,
  vehicleCondition: VehicleCondition | undefined,
  provinceCode: string | undefined,
): TermLimits {
  const panelMax = getYearRules(vehicleYear, vehicleCondition).maxTermAllowed;
  const primeCap = (provinceCode || 'ON') === 'ON' ? desjardinsMaxTerm(vehicleYear) : 0;
  // 2016-2020 only: from 2021 the prime limit (84/96) already meets every subprime sheet's 84.
  if (primeCap === 0) return { primeMaxTerm: panelMax, maxTermAllowed: panelMax };
  return { primeMaxTerm: primeCap, maxTermAllowed: Math.max(primeCap, subprimeMaxTermForYear(vehicleYear)) };
}

export function getYearRules(vehicleYear: number, vehicleCondition?: VehicleCondition): YearRules {
  const currentYear = 2026;

  // New / low-km vehicles: 2024-2026
  if (vehicleCondition === 'new' && vehicleYear >= 2024 && vehicleYear <= currentYear) {
    // 6.95%: promotional fixed rate for 2023-2027 models, up to 96 months (prime rate sheet eff. 2026-11-03).
    return { maxTermAllowed: 96, minApr: 6.95, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0 };
  }

  // Used 2023-2026 — 96mo: CIBC Auto Finance publishes up to 96 months on new OR used through the
  // dealer channel, vehicle up to 10 years old, with "maximum term must equal amortization" (so it is
  // a true 96-month contract, not a long amortization on a short term). TD is consistent.
  // NOTE: every subprime sheet on the panel caps at 84, so 96 is reachable only on prime-tier
  // placements. Because the reducer snaps term to this maximum on a year change, 96 also becomes the
  // default quote for a 2023+ — see calculator-reducer SET_YEAR.
  if (vehicleYear >= 2023) {
    // 6.95%: promotional fixed rate for 2023-2027 models, up to 96 months (prime rate sheet eff. 2026-11-03).
    return { maxTermAllowed: 96, minApr: 6.95, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0 };
  }

  // 2021-2022
  if (vehicleYear >= 2021) {
    // 6.99%: two 2021 units funded at 6.99% in Sep 2026 (one at 188,000 km).
    return { maxTermAllowed: 84, minApr: 6.99, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0 };
  }

  // 2019-2020 — 7.99% observed on National Bank contracts (2026)
  if (vehicleYear >= 2019) {
    // 84: a 2020 was written at 84 months by National Bank (2026 contract).
    return { maxTermAllowed: 84, minApr: 7.99, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0 };
  }

  // 2018 — 8.99% observed on National Bank contracts (2026)
  if (vehicleYear >= 2018) {
    // 72: a 2018 was written at 72 months by Northlake, and Northlake's Apr-2026 booking
    // guide still allows 72 on a 2018 Extra Clean (0-100,000 km).
    // 7.99%: a 2018 funded at 7.99% in Sep 2026. 72 months still holds on the Apr-2026 booking guide
    // (2018, up to 100,000 km).
    return { maxTermAllowed: 72, minApr: 7.99, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0 };
  }

  // 2017 — bank financable: National Bank funded a 2017 at 8.99% (2026)
  if (vehicleYear >= 2017) {
    // 60: Northlake (Apr 2026) and iA (May 2025) both cap a 2017 at 60 months on Clean.
    // Bank financable: National Bank funded a 2017 at 8.99% (2026 contract).
    // 8.49%: a 2017 funded at 8.49% in Oct 2026.
    return { maxTermAllowed: 60, minApr: 8.49, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0.05 };
  }

  // 2015-2016 — bank financable: National Bank (2015) and CIBC (2016) both funded (2026).
  // 2016 — 8.99%: a 2016 funded at 8.99% in Nov 2026 (244,000 km, 36 months). 48 months is the
  // longest on the current booking guides (up to 140,000 km).
  if (vehicleYear >= 2016) {
    return { maxTermAllowed: 48, minApr: 8.99, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0.10 };
  }

  // 2015 — 9.59%: lowest 2015 funded in 2026 (Aug, 36 months); others at 9.99% and 11.49%.
  if (vehicleYear >= 2015) {
    // 48: Northlake (Apr 2026) and iA (May 2025) both allow 48 on a 2015/2016 Clean.
    // 9.99% observed on both the 2015 (National Bank) and 2016 (CIBC) contracts.
    // Bank financable: National Bank funded a 2015, CIBC funded a 2016 (2026 contracts).
    return { maxTermAllowed: 48, minApr: 9.59, isBankFinancable: true, financingTier: 'Prime', minDownPaymentPct: 0.10 };
  }

  // 2012-2014 — 42mo: Quantifi's Vintage grid (2011-2015 Clean, <=125,000 km) allows 42, and a live
  // Northlake DealerCenter test on a 2013 returned a 42-month maximum. The previous 72mo/16.90%
  // came from a LendCare contract; LendCare has since exited auto finance, so it no longer
  // describes anything placeable. 12.95% is Rifco's published Sunset floor.
  if (vehicleYear >= 2012) {
    return { maxTermAllowed: 42, minApr: 12.95, isBankFinancable: false, financingTier: 'Specialty', minDownPaymentPct: 0.25 };
  }

  // 2011 & older — 36mo kept: sits between Quantifi's 2006-2010 Vintage band (30) and its
  // 2011-2015 band (42). Coarse bucket; a 2011 and a 2006 are not really the same deal.
  // Nothing on the panel finances below 2006. 12.95% is Rifco's published Sunset floor.
  return { maxTermAllowed: 36, minApr: 12.95, isBankFinancable: false, financingTier: 'Specialty', minDownPaymentPct: 0.50 };
}

export function computeAmortization(
  loanPrincipal: number, apr: number, termMonths: number, biWeeklyPayment: number
): AmortizationPeriod[] {
  const schedule: AmortizationPeriod[] = [];
  const biWeeklyRate = apr / 100 / 26;
  const totalPeriods = Math.min((termMonths / 12) * 26, 1000);
  let currentBalance = loanPrincipal;

  for (let i = 1; i <= totalPeriods; i++) {
    const interestPayment = currentBalance * biWeeklyRate;
    // Never negative: at extreme rates rounding can leave the payment a hair under the interest.
    const principalPayment = Math.max(0, Math.min(currentBalance, biWeeklyPayment - interestPayment));
    currentBalance = Math.max(0, currentBalance - principalPayment);
    schedule.push({
      period: i,
      payment: principalPayment + interestPayment,
      principal: principalPayment,
      interest: interestPayment,
      balance: currentBalance
    });
    if (currentBalance <= 0) break;
  }
  return schedule;
}

export function computeLumpSumAmortization(
  loanPrincipal: number, apr: number, termMonths: number, biWeeklyPayment: number, extraPayments: Record<number, number>
): { schedule: AmortizationPeriod[]; periodsSaved: number; interestSaved: number } {
  const schedule: AmortizationPeriod[] = [];
  const biWeeklyRate = apr / 100 / 26;
  const maxPeriods = (termMonths / 12) * 26;
  let currentBalance = loanPrincipal;
  let totalInterestPaid = 0;

  for (let i = 1; i <= maxPeriods; i++) {
    const interestPayment = currentBalance * biWeeklyRate;
    const standardPrincipal = Math.max(0, Math.min(currentBalance, biWeeklyPayment - interestPayment));
    const extraAmount = extraPayments[i] || 0;
    const totalPrincipal = Math.min(currentBalance, standardPrincipal + extraAmount);
    const actualPayment = standardPrincipal + interestPayment + extraAmount;
    currentBalance = Math.max(0, currentBalance - totalPrincipal);
    totalInterestPaid += interestPayment;
    schedule.push({
      period: i,
      payment: actualPayment,
      principal: totalPrincipal,
      interest: interestPayment,
      balance: currentBalance,
      extraPayment: extraAmount > 0 ? extraAmount : undefined,
    });
    if (currentBalance <= 0) break;
  }

  // Calculate original schedule for comparison
  const originalSchedule = computeAmortization(loanPrincipal, apr, termMonths, biWeeklyPayment);
  const originalInterest = originalSchedule.reduce((sum, p) => sum + p.interest, 0);
  const periodsSaved = originalSchedule.length - schedule.length;
  const interestSaved = originalInterest - totalInterestPaid;

  return { schedule, periodsSaved, interestSaved };
}

export const calculateAutoLoan = (input: CalculationInput): CalculationResult => {
  const { vehicleYear, vehiclePrice, tradeInValue, lienAmount, downPayment, apr, termMonths, licensingFee, provinceCode, vehicleCondition, lenderAdminFee, dealerAdminFee, ppsaFee, warranty, safetyCertification, otherFees, insuranceProducts } = input;

  const rules = getYearRules(vehicleYear, input.vehicleCondition);
  const provCode = provinceCode || 'ON';
  const desjardinsCap = provCode === 'ON' ? desjardinsMaxTerm(vehicleYear) : 0;
  const { primeMaxTerm, maxTermAllowed } = getTermLimits(vehicleYear, vehicleCondition, provCode);
  const isBankFinancable = rules.isBankFinancable;

  const province = PROVINCES.find(p => p.code === provCode) || PROVINCES[0];
  const regulatingFee = province.regulatingFee;

  // Lender (bank) admin fee defaults to $2,000 in ON, $0 elsewhere
  const lenderAdmin = lenderAdminFee ?? (provCode === 'ON' ? 2000 : 0);
  const financingTier = financingTierFor(apr, termMonths, primeMaxTerm, rules.financingTier);
  const dealerAdmin = dealerAdminFee ?? 0;
  // PPSA is a government registration fee: financed, but not taxable (same treatment as licensing).
  const ppsa = ppsaFee ?? DEFAULT_PPSA_FEE;
  const warrantyFee = warranty ?? 0;
  const safetyFee = safetyCertification ?? 0;
  const otherFeeAmount = otherFees ?? 0;

  // Insurance products (GAP / Life / A&H) — per CRA and provincial rules:
  // A contract of insurance is an EXEMPT supply under the Excise Tax Act
  // (Schedule V), so no GST/HST applies federally. Provincial PST/RST does
  // not apply to insurance premiums either — insurers remit insurance
  // premium tax instead. OMVIC's all-in-price rules (ON) treat these as
  // optional products outside the taxable vehicle price. Quebec is the
  // exception: a specific 9% QST applies to insurance contracts.
  const insuranceTotal = insuranceProducts ?? 0;
  const insuranceTax = provCode === 'QC' ? insuranceTotal * 0.09 : 0;

  // Calculate Federal Luxury Tax: Lesser of 10% of total price or 20% of amount over $100,000
  // CRA: Applies to NEW vehicles only, based on the retail sale price (not admin or regulatory fees)
  const isNew = vehicleCondition === 'new';
  const luxuryTax = (isNew && vehiclePrice > 100000) ? Math.min(vehiclePrice * 0.10, (vehiclePrice - 100000) * 0.20) : 0;

  // 1. Calculate Taxable Amount (trade-in reduces base; luxury tax is taxable; all additional fees/products are taxable)
  const taxableAmount = Math.max(0, vehiclePrice - tradeInValue + lenderAdmin + dealerAdmin + regulatingFee + luxuryTax + warrantyFee + safetyFee + otherFeeAmount);

  // 2. Net equity from trade: negative = positive equity (reduces loan), positive = negative equity
  const netTradeEffect = lienAmount - tradeInValue;
  const maxFinanceableNegativeEquity = Math.round(vehiclePrice * NEGATIVE_EQUITY_CAP);
  
  const negativeEquity = Math.max(0, netTradeEffect);
  const financedNegativeEquity = Math.min(negativeEquity, maxFinanceableNegativeEquity);
  const excessNegativeEquity = Math.max(0, negativeEquity - maxFinanceableNegativeEquity);
  const financedLien = lienAmount - excessNegativeEquity;

  // Net positive equity from trade counts toward minimum down payment
  const netTradeEquity = Math.max(0, tradeInValue - lienAmount);
  const minDownPaymentRequired = Math.max(
    0,
    Math.round(vehiclePrice * rules.minDownPaymentPct) - netTradeEquity,
    excessNegativeEquity,
  );

  // 3. Calculate Sales Taxes
  const pstRate = provCode === 'BC' ? getBcPstRate(vehiclePrice) : province.pstRate;
  const gst = province.taxType === 'HST' ? 0 : taxableAmount * province.gstRate;
  const pst = province.taxType === 'HST' ? 0 : taxableAmount * pstRate;
  const hstAmount = province.taxType === 'HST' ? taxableAmount * province.pstRate : 0;
  const totalTax = gst + pst + hstAmount + insuranceTax;

  // 4. Calculate Loan Principal — the insurance premium is financed; in QC
  // its 9% QST is already part of totalTax above
  const loanPrincipal = Math.max(0, taxableAmount + totalTax + licensingFee + ppsa + financedLien - downPayment + insuranceTotal);

  // 4b. Desjardins rate availability: the sheet's reserve grid gates which APRs
  // are quotable — rates with no reserve at this amount/year/term are excluded.
  const availableAprs = availableDesjardinsRates(loanPrincipal, vehicleYear, termMonths, provCode);
  const desjardinsReservePct = desjardinsReserveFor(apr, loanPrincipal, vehicleYear, termMonths, provCode);

  // 4c. Prime floor: the Desjardins sheet's lowest rate for this deal at a prime term, else the
  // year's guideline floor. Past the prime term the floor is the subprime lender's starting rate.
  const primeFloorApr = desjardinsCap > 0
    ? desjardinsFloorApr(loanPrincipal, vehicleYear, Math.min(termMonths, primeMaxTerm))
    : rules.minApr;
  const pastPrimeTerm = termMonths > primeMaxTerm;
  const subprimeApr = pastPrimeTerm ? subprimeAprFor(vehicleYear, termMonths) : null;
  const minApr = subprimeApr ?? primeFloorApr;
  const defaultApr = subprimeApr ?? Math.round((primeFloorApr + PRIME_DEFAULT_MARKUP) * 100) / 100;

  // 5. Monthly Payment Formula
  const monthlyRate = apr / 100 / 12;
  let monthlyPayment = 0;

  if (apr > 0) {
    const growth = Math.pow(1 + monthlyRate, termMonths);
    // At absurd rates the growth factor overflows; the formula's limit there is interest-only.
    monthlyPayment = Number.isFinite(growth)
      ? loanPrincipal * (monthlyRate * growth) / (growth - 1)
      : loanPrincipal * monthlyRate;
  } else {
    monthlyPayment = loanPrincipal / termMonths;
  }

  // 6. Bi-Weekly Payment
  const biWeeklyPayment = (monthlyPayment * 12) / 26;

  // 7. Amortization Schedule (Bi-Weekly)
  const schedule = computeAmortization(loanPrincipal, apr, termMonths, biWeeklyPayment);

  const totalCost = loanPrincipal + schedule.reduce((sum, p) => sum + p.interest, 0);
  const totalInterest = totalCost - loanPrincipal;

  return {
    loanPrincipal,
    monthlyPayment,
    biWeeklyPayment,
    totalInterest,
    totalCost,
    hst: totalTax, // total combined tax returned in the 'hst' field for compatibility
    gst,
    pst,
    luxuryTax,
    licensingFee,
    maxTermAllowed,
    minApr,
    minDownPaymentRequired,
    isBankFinancable,
    financingTier,
    schedule,
    maxVehiclePrice: toCents(vehiclePrice),
    financedNegativeEquity,
    excessNegativeEquity,
    provinceCode: provCode,
    regulatingFee,
    regulatingFeeName: province.regulatingFeeName,
    lenderAdminFee: lenderAdmin,
    tierLenderFee: tierLenderFeeFor(financingTier, provCode),
    dealerAdminFee: dealerAdmin,
    ppsaFee: ppsa,
    warranty: warrantyFee,
    safetyCertification: safetyFee,
    otherFees: otherFeeAmount,
    insuranceProducts: insuranceTotal,
    insuranceTax,
    availableAprs,
    desjardinsReservePct,
    desjardinsMaxTerm: desjardinsCap,
    primeMaxTerm,
    primeFloorApr,
    defaultApr,
  };
};

export interface ReverseInput {
  targetBiWeeklyPayment: number;
  targetMonthlyPayment: number;
  vehicleYear: number;
  tradeInValue: number;
  lienAmount: number;
  downPayment: number;
  apr?: number;
  termMonths: number;
  licensingFee: number;
  provinceCode?: string;
  vehicleCondition?: VehicleCondition;
  lenderAdminFee?: number;
  dealerAdminFee?: number;
  ppsaFee?: number;
  warranty?: number;
  safetyCertification?: number;
  otherFees?: number;
  /** Optional insurance products (GAP / Life / A&H) financed on the deal */
  insuranceProducts?: number;
}

export const reverseCalculateAutoLoan = (input: ReverseInput): CalculationResult => {
  const { targetBiWeeklyPayment, targetMonthlyPayment, vehicleYear, tradeInValue, lienAmount, downPayment, termMonths, licensingFee, provinceCode, vehicleCondition, lenderAdminFee, dealerAdminFee, ppsaFee, warranty, safetyCertification, otherFees, insuranceProducts } = input;
  const monthlyTarget = targetMonthlyPayment > 0 ? targetMonthlyPayment : (targetBiWeeklyPayment * 26) / 12;

  const provCode = provinceCode || 'ON';
  // Term is condition-based.
  const rules = getYearRules(vehicleYear, input.vehicleCondition);
  const term = Math.min(termMonths, getTermLimits(vehicleYear, vehicleCondition, provCode).maxTermAllowed);
  const apr = input.apr ?? rules.minApr;

  // Binary search for precision and safety under non-linear BC PST and Federal Luxury Tax curves
  let low = 0;
  let high = 2000000; // Cap search space at $2,000,000
  let bestPrice = 0;

  // 40 halvings of $2,000,000 land well inside a cent.
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    const netTradeEffect = lienAmount - tradeInValue;
    const negativeEquity = Math.max(0, netTradeEffect);
    const maxFinanceable = Math.round(mid * NEGATIVE_EQUITY_CAP);
    const excessNegativeEquity = Math.max(0, negativeEquity - maxFinanceable);
    const netTradeEquity = Math.max(0, tradeInValue - lienAmount);
    const minDownRequiredOverall = Math.max(0, Math.round(mid * rules.minDownPaymentPct) - netTradeEquity, excessNegativeEquity);

    let res: CalculationResult;
    try {
      res = calculateAutoLoan({
        vehicleYear,
        vehiclePrice: mid,
        tradeInValue,
        lienAmount,
        downPayment: Math.max(downPayment, minDownRequiredOverall),
        apr,
        termMonths: term,
        licensingFee,
        provinceCode: provCode,
        vehicleCondition,
        lenderAdminFee,
        dealerAdminFee,
        ppsaFee,
        warranty,
        safetyCertification,
        otherFees,
        insuranceProducts,
      });
    } catch {
      break;
    }

    if (res.monthlyPayment <= monthlyTarget) {
      bestPrice = mid;
      low = mid;
    } else {
      high = mid;
    }
  }

  // Whole cents, rounded down so the payment never passes the target. The minimum down payment and
  // the negative-equity cap are whole-dollar figures that step as the price moves, so the payment
  // is re-checked at the chosen cent and walked down if a step pushed it over.
  const quote = (vehiclePrice: number) => {
    const maxFinanceable = Math.round(vehiclePrice * NEGATIVE_EQUITY_CAP);
    const excess = Math.max(0, Math.max(0, lienAmount - tradeInValue) - maxFinanceable);
    const minDown = Math.max(
      0,
      Math.round(vehiclePrice * rules.minDownPaymentPct) - Math.max(0, tradeInValue - lienAmount),
      excess,
    );
    return calculateAutoLoan({
      vehicleYear,
      vehiclePrice,
      tradeInValue,
      lienAmount,
      downPayment: Math.max(downPayment, minDown),
      apr,
      termMonths: term,
      licensingFee,
      provinceCode: provCode,
      vehicleCondition,
      lenderAdminFee,
      dealerAdminFee,
      ppsaFee,
      warranty,
      safetyCertification,
      otherFees,
      insuranceProducts,
    });
  };

  let finalPrice = Math.floor(bestPrice * 100) / 100;
  for (let step = 0; step < 200 && finalPrice > 0 && quote(finalPrice).monthlyPayment > monthlyTarget; step++) {
    finalPrice = toCents(finalPrice - 0.01);
  }

  const forwardResult = quote(finalPrice);

  return {
    ...forwardResult,
    maxVehiclePrice: finalPrice,
  };
};
