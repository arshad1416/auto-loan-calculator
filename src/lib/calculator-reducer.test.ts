import { describe, it, expect } from 'vitest';
import { calculatorReducer } from './calculator-reducer';
import { calculateAutoLoan } from './calculator';
import type { CalculatorState } from './calculator-reducer';
import type { CalculationInput } from './calculator';

const makeState = (overrides: Partial<CalculationInput>, reverseMode = false): CalculatorState => {
  const inputs: CalculationInput = {
    vehicleYear: 2024,
    vehiclePrice: 45000,
    tradeInValue: 0,
    lienAmount: 0,
    downPayment: 5000,
    apr: 6.99,
    termMonths: 84,
    licensingFee: 59,
    provinceCode: 'ON',
    vehicleCondition: 'used',
    ...overrides,
  };
  return {
    inputs,
    results: calculateAutoLoan(inputs),
    showSchedule: false,
    adjustments: null,
    reverseMode,
    targetBiWeeklyPayment: 500,
    targetMonthlyPayment: 0,
    termByYear: {},
    downPaymentRaised: false,
    aprTouched: false,
  };
};

describe('calculatorReducer — Desjardins-backed rate seeding and insurance', () => {
  it('forward SET_YEAR: rate re-seeds to 1% over the Desjardins floor at the prime max term', () => {
    const state = makeState({});
    const next = calculatorReducer(state, { type: 'SET_YEAR', year: 2023 });
    // ~$48k financed on a 2023: the 6.95% promo is the floor
    expect(next.inputs.termMonths).toBe(84);
    expect(next.inputs.apr).toBe(7.95);
    expect(next.results.financingTier).toBe('Prime');
  });

  it('forward SET_YEAR: with nothing financed the floor is the lowest fixed rate', () => {
    const state = makeState({ vehiclePrice: 0, downPayment: 0 });
    const next = calculatorReducer(state, { type: 'SET_YEAR', year: 2024 });
    expect(next.inputs.termMonths).toBe(96);
    expect(next.inputs.apr).toBe(9.99); // 8.99 (7.99 past 84 months) + 1
  });

  it('SET_YEAR resets a typed rate to the new year default, in budget mode too', () => {
    let state = makeState({}, true);
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'apr', value: 5.5 });
    expect(state.aprTouched).toBe(true);
    state = calculatorReducer(state, { type: 'SET_YEAR', year: 2020 });
    expect(state.inputs.termMonths).toBe(72);
    expect(state.inputs.apr).toBe(8.99);
    expect(state.aprTouched).toBe(false);
  });

  it('extending past the prime term switches to Subprime with its rate and a $2,799 admin fee; coming back restores prime', () => {
    let state = calculatorReducer(makeState({}), { type: 'SET_YEAR', year: 2018 });
    expect(state.inputs.termMonths).toBe(48);
    expect(state.inputs.apr).toBe(10.99);
    expect(state.results.financingTier).toBe('Prime');

    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 54 });
    expect(state.inputs.apr).toBe(11.49);
    expect(state.results.financingTier).toBe('Subprime');
    expect(state.inputs.lenderAdminFee).toBe(2799); // the field itself shows the total
    expect(state.results.lenderAdminFee).toBe(2799);

    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 72 });
    expect(state.inputs.apr).toBe(12.99);

    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 36 });
    expect(state.inputs.apr).toBe(10.99);
    expect(state.results.financingTier).toBe('Prime');
    expect(state.inputs.lenderAdminFee).toBe(2000);
  });

  it('a near-prime rate makes the admin fee $2,699; subprime $2,799; back to prime $2,000', () => {
    let state = calculatorReducer(makeState({}), { type: 'SET_YEAR', year: 2018 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'apr', value: 12.49 });
    expect(state.results.financingTier).toBe('Near-prime');
    expect(state.inputs.lenderAdminFee).toBe(2699);
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 72 });
    expect(state.results.financingTier).toBe('Subprime');
    expect(state.inputs.lenderAdminFee).toBe(2799);
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 48 });
    expect(state.results.financingTier).toBe('Prime'); // rate re-seeds to 10.99 on crossing back
    expect(state.inputs.lenderAdminFee).toBe(2000);
  });

  it('a typed admin fee is kept, and the tier fee moves it by the difference', () => {
    let state = calculatorReducer(makeState({}), { type: 'SET_YEAR', year: 2018 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'lenderAdminFee', value: 1500 });
    expect(state.inputs.lenderAdminFee).toBe(1500);
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 72 });
    expect(state.inputs.lenderAdminFee).toBe(2299);
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'lenderAdminFee', value: 2500 });
    expect(state.inputs.lenderAdminFee).toBe(2500); // typed while subprime: taken as the total
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 48 });
    expect(state.inputs.lenderAdminFee).toBe(1701);
  });

  it('budget mode: going subprime raises the admin fee and lowers the max price', () => {
    let state = calculatorReducer(makeState({}, true), { type: 'SET_YEAR', year: 2018 });
    const primePrice = state.results.maxVehiclePrice;
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 72 });
    expect(state.inputs.lenderAdminFee).toBe(2799);
    expect(state.results.lenderAdminFee).toBe(2799);
    expect(state.results.financingTier).toBe('Subprime');
    expect(state.results.maxVehiclePrice).toBeGreaterThan(primePrice); // 72 months still beats 48
  });

  it('a typed rate (the floor itself, say) stays until the term crosses the prime limit', () => {
    let state = calculatorReducer(makeState({}), { type: 'SET_YEAR', year: 2021 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'apr', value: 7.99 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'vehiclePrice', value: 30000 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 72 });
    expect(state.inputs.apr).toBe(7.99);
    expect(state.results.financingTier).toBe('Prime');

    state = calculatorReducer(makeState({ vehicleYear: 2019, termMonths: 60 }), { type: 'SET_FIELD', field: 'apr', value: 8.5 });
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 66 });
    expect(state.inputs.apr).toBe(11.49);
    expect(state.aprTouched).toBe(false);
  });

  it('an untouched rate follows the floor as the amount financed changes', () => {
    let state = calculatorReducer(makeState({ vehiclePrice: 20000 }), { type: 'SET_YEAR', year: 2024 });
    expect(state.inputs.apr).toBe(9.99); // under $30k: no promo; 7.99 is 8.99 at 96mo, + 1
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'vehiclePrice', value: 45000 });
    expect(state.inputs.apr).toBe(7.95); // promo 6.95 now backed
  });

  it('termByYear: restores a manually chosen term when switching years and back', () => {
    let state = makeState({});
    state = calculatorReducer(state, { type: 'SET_FIELD', field: 'termMonths', value: 60 });
    expect(state.termByYear[2024]).toBe(60);

    state = calculatorReducer(state, { type: 'SET_YEAR', year: 2023 });
    expect(state.inputs.termMonths).toBe(84); // no memory for 2023 -> prime max

    state = calculatorReducer(state, { type: 'SET_YEAR', year: 2024 });
    expect(state.inputs.termMonths).toBe(60); // restored
  });

  it('reverse mode: financed insurance reduces the max vehicle price', () => {
    const state = makeState({ apr: 6.99 }, true);
    const without = calculatorReducer(state, { type: 'SET_FIELD', field: 'insuranceProducts', value: 0 });
    const withIns = calculatorReducer(state, { type: 'SET_FIELD', field: 'insuranceProducts', value: 1000 });
    expect(withIns.results.maxVehiclePrice).toBeLessThan(without.results.maxVehiclePrice);
    expect(withIns.results.insuranceProducts).toBe(1000);
  });
});
