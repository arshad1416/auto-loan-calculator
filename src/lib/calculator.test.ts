import { describe, it, expect } from 'vitest';
import { calculateAutoLoan, reverseCalculateAutoLoan } from './calculator';
import type { CalculationInput } from './calculator';
import { calculatorReducer, createInitialState } from './calculator-reducer';

const baseInput: CalculationInput = {
  vehicleYear: 2024,
  vehiclePrice: 45000,
  tradeInValue: 0,
  lienAmount: 0,
  downPayment: 5000,
  apr: 6.99,
  termMonths: 84,
  licensingFee: 56,
};

describe('calculateAutoLoan', () => {
  // ── Year-based lending rules ──────────────────────────────────────

  // In ON the prime limit is the Desjardins amortization table, the slider runs on to the longest
  // subprime term, and the floor is the sheet's lowest rate for the deal (~$48k financed here).
  const year = (vehicleYear: number, termMonths: number, extra: Partial<CalculationInput> = {}) =>
    calculateAutoLoan({ ...baseInput, vehicleYear, termMonths, ...extra });

  it('2024+ vehicles: 96mo prime, nothing past it, 6.95% promo floor, Prime tier', () => {
    const r = year(2024, 96);
    expect(r.primeMaxTerm).toBe(96);
    expect(r.maxTermAllowed).toBe(96);
    expect(r.primeFloorApr).toBe(6.95);
    expect(r.minDownPaymentRequired).toBe(0);
    expect(r.isBankFinancable).toBe(true);
    expect(r.financingTier).toBe('Prime');
  });

  it('2024+ new vehicles: 96mo max, 6.95% floor, Prime tier', () => {
    const r = year(2024, 84, { vehicleCondition: 'new' });
    expect(r.maxTermAllowed).toBe(96);
    expect(r.minApr).toBe(6.95);
    expect(r.financingTier).toBe('Prime');
  });

  it('2021-2023 vehicles: 84mo prime and max (every subprime sheet stops at 84)', () => {
    for (const y of [2021, 2023]) {
      const r = year(y, 84);
      expect(r.primeMaxTerm).toBe(84);
      expect(r.maxTermAllowed).toBe(84);
      expect(r.financingTier).toBe('Prime');
    }
    expect(year(2023, 84).primeFloorApr).toBe(6.95); // promo covers 2023-2027
    expect(year(2021, 84).primeFloorApr).toBe(7.99); // lowest fixed rate
  });

  it('2019-2020 vehicles: 60/72mo prime, extendable to 72/78 near-prime', () => {
    expect(year(2019, 60).primeMaxTerm).toBe(60);
    expect(year(2019, 60).maxTermAllowed).toBe(72);
    expect(year(2020, 72).primeMaxTerm).toBe(72);
    expect(year(2020, 72).maxTermAllowed).toBe(78);
    expect(year(2019, 60).minApr).toBe(7.99);
    expect(year(2019, 60).financingTier).toBe('Prime');
  });

  it('2018 vehicles: 48mo prime, 72mo near-prime, 2% older-model premium on the floor', () => {
    const r = year(2018, 48);
    expect(r.primeMaxTerm).toBe(48);
    expect(r.maxTermAllowed).toBe(72);
    expect(r.primeFloorApr).toBe(9.99);
    expect(r.financingTier).toBe('Prime');
  });

  // 2015-2017 are bank financable: 2026 contracts show National Bank funding a 2015 and a 2017,
  // and CIBC funding a 2016.
  it('2017 vehicles: 36mo prime, 60mo near-prime, 9.99% floor, 5% down', () => {
    const r = year(2017, 36);
    expect(r.primeMaxTerm).toBe(36);
    expect(r.maxTermAllowed).toBe(60);
    expect(r.primeFloorApr).toBe(9.99);
    expect(r.isBankFinancable).toBe(true);
    expect(r.minDownPaymentRequired).toBe(Math.round(45000 * 0.05));
  });

  it('2016 vehicles: 36mo prime, 60mo near-prime (owner figure), 9.99% floor', () => {
    const r = year(2016, 36);
    expect(r.primeMaxTerm).toBe(36);
    expect(r.maxTermAllowed).toBe(60);
    expect(r.primeFloorApr).toBe(9.99);
    expect(r.isBankFinancable).toBe(true);
  });

  it('2015 vehicles: no Desjardins, so the panel guideline is both limits: 48mo, 9.59%, 10% down', () => {
    const r = year(2015, 48);
    expect(r.primeMaxTerm).toBe(48);
    expect(r.maxTermAllowed).toBe(48);
    expect(r.minApr).toBe(9.59);
    expect(r.isBankFinancable).toBe(true);
    expect(r.financingTier).toBe('Prime');
    expect(r.minDownPaymentRequired).toBe(Math.round(45000 * 0.10));
  });

  it('outside Ontario the panel guideline sets the term and there is no near-prime extension', () => {
    const r = year(2018, 72, { provinceCode: 'AB' });
    expect(r.primeMaxTerm).toBe(72);
    expect(r.maxTermAllowed).toBe(72);
    expect(r.minApr).toBe(7.99);
  });

  it('defaults the rate to 1% over the prime floor, and to the subprime entry rate past the prime term', () => {
    expect(year(2024, 96).defaultApr).toBe(7.95);
    expect(year(2021, 84).defaultApr).toBe(8.99);
    expect(year(2018, 48).defaultApr).toBe(10.99);
    expect(year(2018, 54).defaultApr).toBe(11.49); // Santander books a 2018 to 54
    expect(year(2018, 60).defaultApr).toBe(12.99); // only NorthLake books 55-72
    expect(year(2019, 66).defaultApr).toBe(11.49);
    expect(year(2019, 72).defaultApr).toBe(11.99); // EdenPark
    expect(year(2017, 42).defaultApr).toBe(11.49);
    expect(year(2016, 48).defaultApr).toBe(12.99);
    expect(year(2016, 60).defaultApr).toBe(12.9); // owner's 2016 figures
  });

  it('a small amount with no reserve-backed rate still has a floor (lowest fixed rate)', () => {
    const r = year(2024, 96, { vehiclePrice: 0, downPayment: 0, lenderAdminFee: 0 });
    expect(r.availableAprs).toEqual([]);
    expect(r.primeFloorApr).toBe(8.99); // 7.99 extended to 8.99 past 84 months
  });

  it('2012-2014 vehicles: 42mo max, 12.95% min APR, Specialty, 25% down', () => {
    const r = calculateAutoLoan({ ...baseInput, vehicleYear: 2013, vehiclePrice: 30000 });
    expect(r.maxTermAllowed).toBe(42);
    expect(r.minApr).toBe(12.95);
    expect(r.minDownPaymentRequired).toBe(Math.round(30000 * 0.25));
    expect(r.isBankFinancable).toBe(false);
    expect(r.financingTier).toBe('Specialty');
  });

  it('2011 & older vehicles: 36mo max, 12.95% min APR, Specialty, 50% down', () => {
    const r = calculateAutoLoan({ ...baseInput, vehicleYear: 2008 });
    expect(r.maxTermAllowed).toBe(36);
    expect(r.minApr).toBe(12.95);
    expect(r.isBankFinancable).toBe(false);
    expect(r.financingTier).toBe('Specialty');
    expect(r.minDownPaymentRequired).toBe(Math.round(45000 * 0.50));
  });

  // ── HST / fee calculations ────────────────────────────────────────

  it('calculates HST at 13% on (price - trade + admin + OMVIC)', () => {
    // taxable = 45000 - 0 + 2000 + 22 = 47022, HST = 47022 * 0.13 = 6112.86
    const r = calculateAutoLoan(baseInput);
    expect(r.hst).toBeCloseTo(6112.86, 1);
  });

  it('trade-in value reduces taxable amount (trade-in is pre-tax)', () => {
    const noTrade = calculateAutoLoan(baseInput);
    const withTrade = calculateAutoLoan({ ...baseInput, tradeInValue: 10000 });
    // trade-in reduces taxable by 10000, so HST drops by 10000 * 0.13 = 1300
    expect(withTrade.hst).toBeCloseTo(noTrade.hst - 1300, 1);
    expect(withTrade.loanPrincipal).toBeLessThan(noTrade.loanPrincipal);
  });

  it('includes OMVIC ($22), licensing ($56), admin ($2000) and PPSA ($99) fees', () => {
    // taxable = 45000 - 0 + 2000 + 22 = 47022
    // HST = 47022 * 0.13 = 6112.86
    // PPSA ($99 default) is financed but NOT taxable, same as licensing
    // loan principal = 47022 + 6112.86 + 56 + 99 - 5000 = 48289.86
    const r = calculateAutoLoan(baseInput);
    expect(r.loanPrincipal).toBeCloseTo(48289.86, 1);
    expect(r.ppsaFee).toBe(99);
  });

  it('PPSA is financed but not taxed, and can be overridden per deal', () => {
    const base = calculateAutoLoan(baseInput);
    const withPpsa = calculateAutoLoan({ ...baseInput, ppsaFee: 60 });
    // $39 less financed than the $99 default, and no change to tax
    expect(withPpsa.loanPrincipal).toBeCloseTo(base.loanPrincipal - 39, 1);
    expect(withPpsa.hst).toBeCloseTo(base.hst, 1);
    expect(calculateAutoLoan({ ...baseInput, ppsaFee: 0 }).loanPrincipal).toBeCloseTo(base.loanPrincipal - 99, 1);
  });

  // ── Payment math ──────────────────────────────────────────────────

  it('bi-weekly payment × 26 ≈ monthly payment × 12', () => {
    const r = calculateAutoLoan(baseInput);
    const annualBiWeekly = r.biWeeklyPayment * 26;
    const annualMonthly = r.monthlyPayment * 12;
    expect(annualBiWeekly).toBeCloseTo(annualMonthly, 0);
  });

  it('0% APR: payment = principal / periods', () => {
    const r = calculateAutoLoan({ ...baseInput, apr: 0 });
    expect(r.monthlyPayment).toBeCloseTo(r.loanPrincipal / baseInput.termMonths, 2);
  });

  // ── Amortization schedule ─────────────────────────────────────────

  it('produces correct number of bi-weekly periods', () => {
    const r = calculateAutoLoan(baseInput);
    // 84 months = 7 years = 7 * 26 = 182 bi-weekly periods
    expect(r.schedule.length).toBe(182);
  });

  it('each period: principal + interest = payment (within rounding)', () => {
    const r = calculateAutoLoan(baseInput);
    for (const period of r.schedule) {
      expect(period.principal + period.interest).toBeCloseTo(period.payment, 2);
    }
  });

  it('final balance reaches zero', () => {
    const r = calculateAutoLoan(baseInput);
    const last = r.schedule[r.schedule.length - 1];
    expect(last.balance).toBeLessThan(0.01);
  });

  it('total interest equals sum of all period interest', () => {
    const r = calculateAutoLoan(baseInput);
    const sumInterest = r.schedule.reduce((s, p) => s + p.interest, 0);
    expect(r.totalInterest).toBeCloseTo(sumInterest, 1);
  });

  // ── Edge cases ────────────────────────────────────────────────────

  it('zero vehicle price results in zero or near-zero payments', () => {
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 0, downPayment: 0 });
    // Only fees: taxable = 2022, HST = 262.86, principal = 2022 + 262.86 + 56 + 99 (PPSA) = 2439.86
    expect(r.loanPrincipal).toBeCloseTo(2439.86, 1);
  });

  it('large down payment wipes out the loan', () => {
    const r = calculateAutoLoan({ ...baseInput, downPayment: 100000 });
    expect(r.loanPrincipal).toBe(0);
    expect(r.monthlyPayment).toBe(0);
    expect(r.biWeeklyPayment).toBe(0);
    expect(r.totalInterest).toBe(0);
  });

  it('large trade-in can wipe out the taxable amount', () => {
    const r = calculateAutoLoan({ ...baseInput, tradeInValue: 50000 });
    expect(r.loanPrincipal).toBeLessThan(1000); // essentially zero after fees
  });

  it('lien amount increases loan principal by the lien amount', () => {
    const noLien = calculateAutoLoan(baseInput);
    const withLien = calculateAutoLoan({ ...baseInput, lienAmount: 5000 });
    // lien 5000, tradeIn 0 → netTradeEffect = 5000 (negative equity)
    expect(withLien.loanPrincipal).toBeCloseTo(noLien.loanPrincipal + 5000, 1);
    expect(withLien.financedNegativeEquity).toBe(5000);
    expect(withLien.excessNegativeEquity).toBe(0);
  });

  it('positive equity (tradeIn > lien) reduces loan principal', () => {
    // tradeIn 15000, lien 5000 → netTradeEffect = -10000 (positive equity of $10k)
    const r = calculateAutoLoan({ ...baseInput, tradeInValue: 15000, lienAmount: 5000 });
    const noTrade = calculateAutoLoan(baseInput);
    // Loan should be lower than base because $10k positive equity offsets the loan
    expect(r.loanPrincipal).toBeLessThan(noTrade.loanPrincipal - 8000);
    expect(r.financedNegativeEquity).toBe(0);
    expect(r.excessNegativeEquity).toBe(0);
  });

  it('lien over 40% cap: only capped amount financed, excess increases min down payment', () => {
    // 40% of $45,000 = $18,000. Lien of $25,000 → $7,000 excess
    const r = calculateAutoLoan({ ...baseInput, lienAmount: 25000 });
    expect(r.financedNegativeEquity).toBe(18000);
    expect(r.excessNegativeEquity).toBe(7000);
    expect(r.minDownPaymentRequired).toBe(7000); // comes from excess, not year rules
  });

  it('2014+ lien over 40% cap: excess adds to year-based min down payment', () => {
    // 2014 vehicle: 25% year-based min down = $7,500, 40% cap on $30,000 = $12,000. Lien of $20,000 → $8,000 excess
    // minDownPaymentRequired = max($7,500, $8,000) = $8,000
    const r = calculateAutoLoan({ ...baseInput, vehicleYear: 2014, vehiclePrice: 30000, lienAmount: 20000 });
    expect(r.financedNegativeEquity).toBe(12000);
    expect(r.excessNegativeEquity).toBe(8000);
    expect(r.minDownPaymentRequired).toBe(8000);
    // Loan principal uses capped lien ($12,000), not full $20,000
    expect(r.loanPrincipal).toBeGreaterThan(0);
  });

  // ── Trade-in equity counts toward minimum down payment ─────────────

  it('trade-in equity reduces minimum down payment (2012-2014, 25% rule)', () => {
    // 2013 vehicle with 25% min down: $30,000 × 25% = $7,500
    // Trade-in $5,000 with $0 lien → netTradeEquity = $5,000
    // minDownPaymentRequired = max(0, $7,500 - $5,000, $0) = $2,500
    const r = calculateAutoLoan({
      ...baseInput, vehicleYear: 2013, vehiclePrice: 30000,
      tradeInValue: 5000, lienAmount: 0, downPayment: 2500,
    });
    expect(r.minDownPaymentRequired).toBe(2500);
  });

  it('trade-in equity can fully cover the minimum down payment (2015-2016, 10% rule)', () => {
    // 2015 vehicle with 10% min down: $45,000 × 10% = $4,500
    // Trade-in $10,000 with $0 lien → netTradeEquity = $10,000
    // minDownPaymentRequired = max(0, $4,500 - $10,000, $0) = $0
    const r = calculateAutoLoan({
      ...baseInput, vehicleYear: 2015, tradeInValue: 10000, lienAmount: 0,
    });
    expect(r.minDownPaymentRequired).toBe(0);
  });

  it('no trade-in still produces correct minimum down payment', () => {
    // 2013 vehicle with $30k, no trade-in → $7,500 min down (25%)
    const r = calculateAutoLoan({ ...baseInput, vehicleYear: 2013, vehiclePrice: 30000, tradeInValue: 0, lienAmount: 0 });
    expect(r.minDownPaymentRequired).toBe(7500);
  });

  it('negative equity (lien > tradeInValue) does not get false credit', () => {
    // 2013 vehicle with 25% min down: $30,000 × 25% = $7,500
    // tradeIn $3,000, lien $8,000 → netTradeEffect = $5,000 (negative equity)
    // netTradeEquity = max(0, $3,000 - $8,000) = $0 → no reduction
    // 40% cap on $30k = $12,000, excess = $0 (since $5k < $12k)
    // minDownPaymentRequired = max(0, $7,500 - $0, $0) = $7,500
    const r = calculateAutoLoan({
      ...baseInput, vehicleYear: 2013, vehiclePrice: 30000,
      tradeInValue: 3000, lienAmount: 8000, downPayment: 7500,
    });
    expect(r.excessNegativeEquity).toBe(0);
    expect(r.minDownPaymentRequired).toBe(7500);
  });
});

describe('reverseCalculateAutoLoan', () => {
  it('calculates max vehicle price from target bi-weekly payment', () => {
    const r = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 500, targetMonthlyPayment: 0, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 0, termMonths: 84, licensingFee: 56 });
    // Bounds reflect the 2023+ floor of 6.95% (no apr passed, so minApr is used).
    expect(r.maxVehiclePrice).toBeGreaterThan(60000);
    expect(r.maxVehiclePrice).toBeLessThan(63000);
    expect(r.biWeeklyPayment).toBeCloseTo(500, 0);
  });

  it('converts target monthly to bi-weekly automatically', () => {
    const r = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 0, targetMonthlyPayment: 1000, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 0, termMonths: 84, licensingFee: 56 });
    expect(r.biWeeklyPayment).toBeCloseTo(461.54, 0);
  });
  it('2014 vehicle gets 12.95% APR, 42mo max term, Specialty, 25% down', () => {
    const r = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 400, targetMonthlyPayment: 0, vehicleYear: 2014, tradeInValue: 0, lienAmount: 0, downPayment: 7500, termMonths: 60, licensingFee: 56 });
    expect(r.maxTermAllowed).toBe(42);
    expect(r.minApr).toBe(12.95);
    expect(r.isBankFinancable).toBe(false);
    expect(r.financingTier).toBe('Specialty');
    expect(r.loanPrincipal).toBeGreaterThan(0);
    expect(r.schedule.length).toBeGreaterThan(0);
  });
  it('pre-2010 vehicle gets 12.95% APR, 36mo, Specialty', () => {
    const r = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 300, targetMonthlyPayment: 0, vehicleYear: 2008, tradeInValue: 0, lienAmount: 0, downPayment: 0, termMonths: 36, licensingFee: 56 });
    expect(r.maxTermAllowed).toBe(36);
    expect(r.minApr).toBe(12.95);
    expect(r.isBankFinancable).toBe(false);
    expect(r.financingTier).toBe('Specialty');
  });
  // Uses a 2024 so both terms sit under maxTermAllowed. On an old-year vehicle both requested terms
  // would clamp to the year cap and produce identical prices, which tests the clamp, not the term.
  it('shorter term reduces max vehicle price', () => {
    const r72 = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 400, targetMonthlyPayment: 0, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 7500, termMonths: 72, licensingFee: 56 });
    const r48 = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 400, targetMonthlyPayment: 0, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 7500, termMonths: 48, licensingFee: 56 });
    expect(r48.maxVehiclePrice).toBeLessThan(r72.maxVehiclePrice);
    expect(r48.biWeeklyPayment).toBeCloseTo(400, 0);
  });

  it('lien over 40% cap reduces max vehicle price in reverse mode', () => {
    const noLien = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 400, targetMonthlyPayment: 0, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 0, termMonths: 84, licensingFee: 56 });
    const withLien = reverseCalculateAutoLoan({ targetBiWeeklyPayment: 400, targetMonthlyPayment: 0, vehicleYear: 2024, tradeInValue: 0, lienAmount: 15000, downPayment: 0, termMonths: 84, licensingFee: 56 });
    // Lien exceeding 40% cap should reduce maxPrice since less negative equity is financeable
    expect(withLien.maxVehiclePrice).toBeLessThan(noLien.maxVehiclePrice);
  });

  it('trade-in equity increases max vehicle price in reverse mode (2014 vehicle, 25% down)', () => {
    // 2014 Specialty vehicle: 25% min down. No trade: minDownRequiredOverall = 25% of price.
    // With trade-in of $5k (0 lien): minDownRequiredOverall = max(0, 25% price - $5k, $0).
    // Lower constraint → can afford higher-priced vehicle.
    const noTrade = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 400, targetMonthlyPayment: 0,
      vehicleYear: 2014, tradeInValue: 0, lienAmount: 0,
      downPayment: 7500, termMonths: 60, licensingFee: 56,
    });
    const withTrade = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 400, targetMonthlyPayment: 0,
      vehicleYear: 2014, tradeInValue: 5000, lienAmount: 0,
      downPayment: 7500, termMonths: 60, licensingFee: 56,
    });
    expect(withTrade.maxVehiclePrice).toBeGreaterThan(noTrade.maxVehiclePrice);
  });
});

describe('Province-specific calculations', () => {
  it('calculates correct tax for Alberta (5% GST only, $10 AMVIC levy, $0 admin fee)', () => {
    // Alberta code is AB. GST = 5%, PST = 0. Admin fee = 0. Regulating fee = 10.
    // taxable base = 45000 - 0 + 0 + 10 = 45010
    // GST = 45010 * 0.05 = 2250.5
    // PST = 0
    const r = calculateAutoLoan({ ...baseInput, provinceCode: 'AB' });
    expect(r.gst).toBeCloseTo(2250.5, 1);
    expect(r.pst).toBe(0);
    expect(r.hst).toBeCloseTo(2250.5, 1); // hst is combined tax field
  });

  it('calculates correct tax for British Columbia (5% GST + progressive PST, $10 VSA levy, $0 admin fee)', () => {
    // BC code is BC.
    // Price = 45000 (< 55000) -> PST = 7%. Regulating fee = 10. Admin fee = 0.
    // taxable base = 45000 - 0 + 0 + 10 = 45010
    // GST = 45010 * 0.05 = 2250.5
    // PST = 45010 * 0.07 = 3150.7
    // Total Tax = 5401.2
    const r = calculateAutoLoan({ ...baseInput, provinceCode: 'BC' });
    expect(r.gst).toBeCloseTo(2250.5, 1);
    expect(r.pst).toBeCloseTo(3150.7, 1);
    expect(r.hst).toBeCloseTo(5401.2, 1);
  });

  it('handles progressive BC PST rates for high-end vehicles ($0 admin fee, used = no luxury tax)', () => {
    // Price = 130000 -> BC PST rate is 15%. Admin fee = 0. Regulating fee = 10.
    // No luxury tax (used vehicle by default)
    // taxable base = 130000 - 0 + 0 + 10 = 130010
    // GST = 130010 * 0.05 = 6500.5
    // PST = 130010 * 0.15 = 19501.5
    // Total Tax = 26002.0
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 130000, provinceCode: 'BC' });
    expect(r.luxuryTax).toBe(0);
    expect(r.gst).toBeCloseTo(6500.5, 1);
    expect(r.pst).toBeCloseTo(19501.5, 1);
    expect(r.hst).toBeCloseTo(26002.0, 1);
  });

  it('runs reverse calculation correctly in BC with progressive PST rates', () => {
    // Test reverse calculation with target bi-weekly payment in BC
    const r = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 500,
      targetMonthlyPayment: 0,
      vehicleYear: 2024,
      tradeInValue: 0,
      lienAmount: 0,
      downPayment: 0,
      termMonths: 84,
      licensingFee: 150,
      provinceCode: 'BC',
    });
    expect(r.maxVehiclePrice).toBeGreaterThan(50000);
    expect(r.biWeeklyPayment).toBeCloseTo(500, 0);
  });
});

describe('Federal Luxury Tax', () => {
  it('applies 0 luxury tax to used vehicles even above $100,000', () => {
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 150000, vehicleCondition: 'used' });
    expect(r.luxuryTax).toBe(0);
  });

  it('applies 0 luxury tax when vehicleCondition is not set (defaults to used)', () => {
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 150000 });
    expect(r.luxuryTax).toBe(0);
  });

  it('applies 0 luxury tax to new vehicles priced at or below $100,000', () => {
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 95000, vehicleCondition: 'new' });
    expect(r.luxuryTax).toBe(0);
  });

  it('applies luxury tax to new vehicles above $100,000 (lesser of 10% or 20% of excess)', () => {
    // Vehicle price = 110,000, new
    // 10% of 110,000 = 11,000
    // 20% of (110,000 - 100,000) = 2,000
    // Lesser is 2,000
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 110000, provinceCode: 'ON', vehicleCondition: 'new' });
    expect(r.luxuryTax).toBeCloseTo(2000, 1);
  });

  it('applies 10% luxury tax rate class for extremely high-end new vehicles', () => {
    // Vehicle price = 250,000, new
    // 10% of 250,000 = 25,000
    // 20% of 150,000 = 30,000
    // Lesser is 25,000
    const r = calculateAutoLoan({ ...baseInput, vehiclePrice: 250000, provinceCode: 'ON', vehicleCondition: 'new' });
    expect(r.luxuryTax).toBeCloseTo(25000, 1);
  });

  it('calculates reverse loan price correctly when luxury tax is triggered on new vehicle', () => {
    const r = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 1200,
      targetMonthlyPayment: 0,
      vehicleYear: 2024,
      tradeInValue: 0,
      lienAmount: 0,
      downPayment: 10000,
      termMonths: 84,
      licensingFee: 59,
      provinceCode: 'ON',
      vehicleCondition: 'new',
    });
    expect(r.maxVehiclePrice).toBeGreaterThan(100000);
    expect(r.biWeeklyPayment).toBeCloseTo(1200, 0);
  });
});

describe('Additional fees & products', () => {
  it('lender admin fee defaults to $2,000 in Ontario', () => {
    const r = calculateAutoLoan({ ...baseInput, provinceCode: 'ON' });
    expect(r.lenderAdminFee).toBe(2000);
  });

  it('lender admin fee defaults to $0 outside Ontario', () => {
    const r = calculateAutoLoan({ ...baseInput, provinceCode: 'BC' });
    expect(r.lenderAdminFee).toBe(0);
  });

  it('lender admin fee can be overridden', () => {
    const r = calculateAutoLoan({ ...baseInput, provinceCode: 'ON', lenderAdminFee: 500 });
    expect(r.lenderAdminFee).toBe(500);
    // Taxable amount should be lower with reduced admin fee
    const rDefault = calculateAutoLoan({ ...baseInput, provinceCode: 'ON' });
    expect(r.hst).toBeLessThan(rDefault.hst);
  });

  it('dealer admin fee is user-editable and taxable', () => {
    const noDealer = calculateAutoLoan(baseInput);
    const withDealer = calculateAutoLoan({ ...baseInput, dealerAdminFee: 500 });
    // $500 dealer admin × 13% HST = $65 more tax
    expect(withDealer.hst).toBeCloseTo(noDealer.hst + 65, 1);
    expect(withDealer.dealerAdminFee).toBe(500);
  });

  it('warranty is added to taxable amount and taxed', () => {
    const noWarranty = calculateAutoLoan(baseInput);
    const withWarranty = calculateAutoLoan({ ...baseInput, warranty: 3000 });
    // $3,000 warranty × 13% HST = $390 more tax
    expect(withWarranty.hst).toBeCloseTo(noWarranty.hst + 390, 1);
    expect(withWarranty.warranty).toBe(3000);
  });

  it('safety certification is added to taxable amount and taxed', () => {
    const noSafety = calculateAutoLoan(baseInput);
    const withSafety = calculateAutoLoan({ ...baseInput, safetyCertification: 150 });
    // $150 safety cert × 13% HST = $19.50 more tax
    expect(withSafety.hst).toBeCloseTo(noSafety.hst + 19.50, 1);
    expect(withSafety.safetyCertification).toBe(150);
  });

  it('other fees are added to taxable amount and taxed', () => {
    const noOther = calculateAutoLoan(baseInput);
    const withOther = calculateAutoLoan({ ...baseInput, otherFees: 500 });
    // $500 other fees × 13% HST = $65 more tax
    expect(withOther.hst).toBeCloseTo(noOther.hst + 65, 1);
    expect(withOther.otherFees).toBe(500);
  });

  it('all additional fees combined increase loan principal', () => {
    const withAll = calculateAutoLoan({
      ...baseInput,
      provinceCode: 'ON',
      dealerAdminFee: 800,
      warranty: 3000,
      safetyCertification: 150,
      otherFees: 500,
    });
    // baseOn already has $2,000 lender admin; withAll adds dealer + warranty + safety + other
    const baseOn = calculateAutoLoan(baseInput);
    const extraFeeTotal = 800 + 3000 + 150 + 500; // dealer + warranty + safety + other
    const extraTax = extraFeeTotal * 0.13;
    expect(withAll.loanPrincipal).toBeCloseTo(baseOn.loanPrincipal + extraFeeTotal + extraTax, 1);
  });

  it('additional fees work correctly in Alberta (5% GST only)', () => {
    const r = calculateAutoLoan({
      ...baseInput,
      provinceCode: 'AB',
      warranty: 2000,
      safetyCertification: 100,
      otherFees: 0,
    });
    // GST = 5% of fee total = $105
    expect(r.warranty).toBe(2000);
    expect(r.safetyCertification).toBe(100);
    expect(r.hst).toBeGreaterThan(calculateAutoLoan({ ...baseInput, provinceCode: 'AB' }).hst);
  });

  it('additional fees reduce max vehicle price in reverse mode', () => {
    const noFees = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 500,
      targetMonthlyPayment: 0,
      vehicleYear: 2024,
      tradeInValue: 0,
      lienAmount: 0,
      downPayment: 0,
      termMonths: 84,
      licensingFee: 59,
      provinceCode: 'ON',
    });
    const withFees = reverseCalculateAutoLoan({
      targetBiWeeklyPayment: 500,
      targetMonthlyPayment: 0,
      vehicleYear: 2024,
      tradeInValue: 0,
      lienAmount: 0,
      downPayment: 0,
      termMonths: 84,
      licensingFee: 59,
      provinceCode: 'ON',
      warranty: 3000,
    });
    // $3,000 warranty should reduce max vehicle price since budget is fixed
    expect(withFees.maxVehiclePrice).toBeLessThan(noFees.maxVehiclePrice);
  });
});

// ── Reducer behaviour ─────────────────────────────────────────────────

describe('calculatorReducer', () => {
  const withPrice = (price: number) =>
    calculatorReducer(createInitialState(), { type: 'SET_FIELD', field: 'vehiclePrice', value: price });

  it('remembers the term chosen for each year across year switches', () => {
    let s = withPrice(30000);
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2018 });
    expect(s.inputs.termMonths).toBe(48); // no prior pick -> Desjardins-placeable year max (ON)

    s = calculatorReducer(s, { type: 'SET_FIELD', field: 'termMonths', value: 48 });
    expect(s.inputs.termMonths).toBe(48);

    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2023 });
    expect(s.inputs.termMonths).toBe(84); // no pick for 2023 -> Desjardins-placeable year max

    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2018 });
    expect(s.inputs.termMonths).toBe(48); // the 2018 pick is restored
  });

  it('caps a remembered term that exceeds a later year maximum', () => {
    let s = withPrice(30000);
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2023 });
    s = calculatorReducer(s, { type: 'SET_FIELD', field: 'termMonths', value: 96 });
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2013 });
    expect(s.inputs.termMonths).toBe(42); // 2012-2014 max, not the remembered 96
  });

  it('keeps the entered down payment when the year changes, even if now below minimum', () => {
    let s = withPrice(20000);
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2016 });
    s = calculatorReducer(s, { type: 'SET_FIELD', field: 'downPayment', value: 3000 });
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2013 }); // needs 25% = $5,000
    expect(s.inputs.downPayment).toBe(3000); // not discarded
    expect(s.results.minDownPaymentRequired).toBe(5000); // note tells the user
    expect(s.downPaymentRaised).toBe(false);
  });

  it('raises a short down payment to the minimum on blur and flags it', () => {
    let s = withPrice(30000);
    s = calculatorReducer(s, { type: 'SET_YEAR', year: 2013 });
    s = calculatorReducer(s, { type: 'SET_FIELD', field: 'downPayment', value: 1000 });
    expect(s.inputs.downPayment).toBe(1000); // typing is never interrupted

    s = calculatorReducer(s, { type: 'COMMIT_DOWN_PAYMENT' });
    expect(s.inputs.downPayment).toBe(7500); // 25% of 30000
    expect(s.downPaymentRaised).toBe(true);

    s = calculatorReducer(s, { type: 'SET_FIELD', field: 'downPayment', value: 9000 });
    expect(s.downPaymentRaised).toBe(false); // flag clears once the user edits again
  });
});

// ── Desjardins reserve-gated rate availability ─────────────────────

describe('Desjardins reserve gating in calculateAutoLoan', () => {
  it('exposes the sheet-backed rate list and cap for an ON deal', () => {
    const r = calculateAutoLoan(baseInput); // 2024, ~$48k financed, 84mo
    // every rate in the list carries reserve at this amount; promos lead
    expect(r.availableAprs[0]).toMatchObject({ apr: 6.95, kind: 'promo' });
    expect(r.availableAprs.map((x) => x.apr)).toContain(9.99);
    expect(r.desjardinsMaxTerm).toBe(96);
    // baseInput's 6.99% is not a sheet rate -> no reserve
    expect(r.desjardinsReservePct).toBeNull();
  });

  it('empties the rate list past the Desjardins term cap', () => {
    const r = calculateAutoLoan({ ...baseInput, vehicleYear: 2020, termMonths: 78 });
    expect(r.desjardinsMaxTerm).toBe(72);
    expect(r.availableAprs).toEqual([]); // no Desjardins rate backs a 78mo 2020
    expect(calculateAutoLoan({ ...baseInput, vehicleYear: 2020, termMonths: 72 }).availableAprs.length).toBeGreaterThan(0);
  });

  it('shows a reserve for a sheet rate and null for an off-sheet rate', () => {
    const promo = calculateAutoLoan({ ...baseInput, apr: 6.95 });
    // ~$48k financed lands in the $40,000-$49,999 bracket: promo 6.95% reserve is 0.15%
    expect(promo.desjardinsReservePct).toBe(0.15);
  });
});

// ── Insurance products (GAP / Life / A&H) ──────────────────────────

describe('insurance products tax treatment', () => {
  it('ON: insurance products are financed but HST-exempt', () => {
    const withIns = calculateAutoLoan({ ...baseInput, insuranceProducts: 1000 });
    const without = calculateAutoLoan(baseInput);
    expect(withIns.hst).toBeCloseTo(without.hst, 2); // no tax on the premium (CRA exempt supply)
    expect(withIns.insuranceTax).toBe(0);
    expect(withIns.loanPrincipal).toBeCloseTo(without.loanPrincipal + 1000, 2);
  });

  it('QC: 9% QST applies to insurance premiums and rides in the principal', () => {
    const withIns = calculateAutoLoan({ ...baseInput, provinceCode: 'QC', insuranceProducts: 1000 });
    const without = calculateAutoLoan({ ...baseInput, provinceCode: 'QC' });
    expect(withIns.insuranceTax).toBeCloseTo(90, 2);
    expect(withIns.hst - without.hst).toBeCloseTo(90, 2);
    expect(withIns.loanPrincipal - without.loanPrincipal).toBeCloseTo(1090, 2);
  });

  it('insurance is excluded from the taxable base (unlike taxable products)', () => {
    const base = calculateAutoLoan(baseInput);
    const ins = calculateAutoLoan({ ...baseInput, insuranceProducts: 5000 });
    const warr = calculateAutoLoan({ ...baseInput, warranty: 5000 });
    expect(ins.hst - base.hst).toBe(0);
    expect(warr.hst - base.hst).toBeCloseTo(650, 2); // $5,000 warranty adds 13% HST
  });

  it('reverse mode: financed insurance reduces the max vehicle price', () => {
    const base = { targetBiWeeklyPayment: 0, targetMonthlyPayment: 500, vehicleYear: 2024, tradeInValue: 0, lienAmount: 0, downPayment: 5000, apr: 6.99, termMonths: 84, licensingFee: 56 };
    const withIns = reverseCalculateAutoLoan({ ...base, insuranceProducts: 1000 });
    const without = reverseCalculateAutoLoan(base);
    expect(withIns.maxVehiclePrice).toBeLessThan(without.maxVehiclePrice);
  });
});

describe('financingTierFor - tier follows the rate and term quoted', () => {
  const tier = (apr: number, termMonths: number, year = 2024) =>
    calculateAutoLoan({ ...baseInput, vehicleYear: year, apr, termMonths }).financingTier;

  it('prime rate stays Prime at every term a prime sheet writes, 96 included', () => {
    expect(tier(6.95, 96)).toBe('Prime');
    expect(tier(10.99, 96)).toBe('Prime');
    expect(tier(8.49, 60)).toBe('Prime');
  });

  it('above 10.99% is Near-prime at any term', () => {
    expect(tier(11.0, 60)).toBe('Near-prime');
    expect(tier(12.99, 84)).toBe('Near-prime');
    expect(tier(17.99, 96)).toBe('Near-prime');
  });

  it('a term past the prime limit is Subprime even at a prime rate', () => {
    expect(tier(9.99, 36, 2017)).toBe('Prime');
    expect(tier(9.99, 42, 2017)).toBe('Subprime');
    expect(tier(7.99, 72, 2020)).toBe('Prime');
    expect(tier(7.99, 78, 2020)).toBe('Subprime');
    expect(tier(12.99, 48, 2016)).toBe('Subprime');
  });

  it('reports the tier lender fee: $0 prime, $699 near-prime, $799 subprime, without adding it itself', () => {
    const deal = { ...baseInput, vehicleYear: 2016, lenderAdminFee: 2000, provinceCode: 'ON' };
    const prime = calculateAutoLoan({ ...deal, apr: 10.99, termMonths: 36 });
    const near = calculateAutoLoan({ ...deal, apr: 12.49, termMonths: 36 });
    const sub = calculateAutoLoan({ ...deal, apr: 12.99, termMonths: 48 });
    expect([prime.financingTier, near.financingTier, sub.financingTier]).toEqual(['Prime', 'Near-prime', 'Subprime']);
    expect([prime.tierLenderFee, near.tierLenderFee, sub.tierLenderFee]).toEqual([0, 699, 799]);
    // the fee lives in the lenderAdminFee input; the calculator charges exactly what it is given
    expect(sub.lenderAdminFee).toBe(2000);
  });

  it('no tier lender fee outside Ontario or on Specialty years', () => {
    expect(calculateAutoLoan({ ...baseInput, vehicleYear: 2018, apr: 12.99, termMonths: 72, provinceCode: 'AB' }).tierLenderFee).toBe(0);
    expect(calculateAutoLoan({ ...baseInput, vehicleYear: 2013, apr: 15.99, termMonths: 42 }).tierLenderFee).toBe(0);
  });

  it('a prime rate at 96 months stays Prime', () => {
    expect(tier(9.99, 96)).toBe('Prime');
  });

  it('years no bank sheet covers stay Specialty whatever the rate', () => {
    expect(tier(9.99, 36, 2013)).toBe('Specialty');
    expect(tier(15.99, 36, 2013)).toBe('Specialty');
  });
});
