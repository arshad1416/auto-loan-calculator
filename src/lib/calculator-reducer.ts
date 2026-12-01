import { calculateAutoLoan, reverseCalculateAutoLoan, PROVINCES } from './calculator';
import type { CalculationInput, CalculationResult } from './calculator';

// ── Types ───────────────────────────────────────────────────────────

export interface Adjustment {
  apr: { from: number; to: number } | null;
  termMonths: { from: number; to: number } | null;
  downPayment: { from: number; to: number } | null;
}

export interface CalculatorState {
  inputs: CalculationInput;
  results: CalculationResult;
  showSchedule: boolean;
  adjustments: Adjustment | null;
  reverseMode: boolean;
  targetBiWeeklyPayment: number;
  targetMonthlyPayment: number;
  /** Terms the user picked, keyed by vehicle year, so switching years and back restores their choice. */
  termByYear: Record<number, number>;
  /** True when we raised the down payment to the year's minimum, so the note can stay red. */
  downPaymentRaised: boolean;
  /**
   * True once the user types a rate. Until then the rate follows the deal's default (prime floor + 1%,
   * or the near-prime rate past the prime term). A year change or crossing the prime term resets it.
   */
  aprTouched: boolean;
}

export type CalculatorAction =
  | { type: 'SET_FIELD'; field: keyof CalculationInput; value: number | string }
  | { type: 'COMMIT_DOWN_PAYMENT' }
  | { type: 'SET_YEAR'; year: number }
  | { type: 'TOGGLE_SCHEDULE' }
  | { type: 'DISMISS_ADJUSTMENTS' }
  | { type: 'TOGGLE_MODE' }
  | { type: 'SET_TARGET_BIWEEKLY'; value: number }
  | { type: 'SET_TARGET_MONTHLY'; value: number }
  | { type: 'RESET' };

/** Rounds a dollar amount to the nearest cent. */
const toCents = (amount: number): number => Math.round(amount * 100) / 100;

// ── No URL state — all state is in-memory only ──────────────────────

export function syncURL(_state: CalculatorState): void {
  // No-op: state is stored in React memory only, never in the URL
}

// ── Defaults ────────────────────────────────────────────────────────

const DEFAULTS: CalculationInput = {
  vehicleYear: new Date().getFullYear(),
  vehiclePrice: 0,
  tradeInValue: 0,
  lienAmount: 0,
  downPayment: 0,
  apr: 7.99,
  termMonths: 84,
  licensingFee: 59,
  lenderAdminFee: 0,
  dealerAdminFee: 0,
  ppsaFee: 99, // market average for prime and subprime (owner, 2026-12-01)
  warranty: 0,
  safetyCertification: 0,
  otherFees: 0,
  insuranceProducts: 0,
};

function runReverseCalc(state: CalculatorState, overrides: Partial<CalculatorState>): CalculationResult {
  const s = { ...state, ...overrides };
  return reverseCalculateAutoLoan({
    targetBiWeeklyPayment: s.targetBiWeeklyPayment,
    targetMonthlyPayment: s.targetMonthlyPayment,
    vehicleYear: s.inputs.vehicleYear,
    tradeInValue: s.inputs.tradeInValue,
    lienAmount: s.inputs.lienAmount,
    downPayment: s.inputs.downPayment,
    apr: s.inputs.apr,
    termMonths: s.inputs.termMonths,
    licensingFee: s.inputs.licensingFee,
    provinceCode: s.inputs.provinceCode,
    vehicleCondition: s.inputs.vehicleCondition,
    lenderAdminFee: s.inputs.lenderAdminFee,
    dealerAdminFee: s.inputs.dealerAdminFee,
    warranty: s.inputs.warranty,
    safetyCertification: s.inputs.safetyCertification,
    otherFees: s.inputs.otherFees,
    insuranceProducts: s.inputs.insuranceProducts,
  });
}

// ── Initial state ───────────────────────────────────────────────────

export function createInitialState(_skipUrl = false): CalculatorState {
  const inputs = { ...DEFAULTS };

  // Apply province defaults for licensing and lender fees
  if (inputs.provinceCode) {
    const province = PROVINCES.find(p => p.code === inputs.provinceCode);
    if (province) inputs.licensingFee = province.defaultLicensingFee;
  }
  {
    const provCode = inputs.provinceCode || 'ON';
    inputs.lenderAdminFee = provCode === 'ON' ? 2000 : 0;
  }

  const firstPass = calculateAutoLoan(inputs);
  inputs.termMonths = Math.min(inputs.termMonths, firstPass.primeMaxTerm);
  inputs.downPayment = firstPass.minDownPaymentRequired;
  inputs.apr = calculateAutoLoan(inputs).defaultApr;
  const results = calculateAutoLoan(inputs);

  const reverseMode = false;
  const targetBiWeeklyPayment = 500;
  const targetMonthlyPayment = Math.round(500 * 26 / 12);

  const initialState: CalculatorState = {
    inputs,
    results,
    showSchedule: false,
    adjustments: null,
    reverseMode,
    targetBiWeeklyPayment,
    targetMonthlyPayment,
    termByYear: {},
    downPaymentRaised: false,
    aprTouched: false,
  };

  if (reverseMode) {
    initialState.inputs.termMonths = initialState.results.primeMaxTerm;
    initialState.results = runReverseCalc(initialState, {});
    initialState.inputs.downPayment = initialState.results.minDownPaymentRequired;
    initialState.inputs.vehiclePrice = initialState.results.maxVehiclePrice;
    // Re-run with clamped down payment
    initialState.results = runReverseCalc(initialState, {});
  }

  return initialState;
}

// ── Reducer ─────────────────────────────────────────────────────────

/** Records a manually chosen term against the current vehicle year. */
function rememberTerm(
  state: CalculatorState,
  action: { field: keyof CalculationInput },
  newInputs: CalculationInput,
): Record<number, number> {
  if (action.field !== 'termMonths') return state.termByYear;
  return { ...state.termByYear, [newInputs.vehicleYear]: newInputs.termMonths };
}

/** True when the term sits on the other side of the prime limit from `fromTerm`. */
function crossedPrimeTerm(fromTerm: number, toTerm: number, primeMaxTerm: number): boolean {
  return (fromTerm > primeMaxTerm) !== (toTerm > primeMaxTerm);
}

/**
 * Settles the rate and results for a forward (payment) quote: the rate follows the deal's default
 * unless the user typed one. One extra pass is enough, since the default depends only on the
 * amount financed, year and term, never on the rate itself.
 */
function settleForward(inputs: CalculationInput, aprTouched: boolean): { inputs: CalculationInput; results: CalculationResult } {
  const results = calculateAutoLoan(inputs);
  if (aprTouched || inputs.apr === results.defaultApr) return { inputs, results };
  const reseeded = { ...inputs, apr: results.defaultApr };
  return { inputs: reseeded, results: calculateAutoLoan(reseeded) };
}

/** Same as settleForward for budget (reverse) mode, where the price is solved from the payment. */
function settleReverse(state: CalculatorState, inputs: CalculationInput, aprTouched: boolean): { inputs: CalculationInput; results: CalculationResult } {
  const results = runReverseCalc({ ...state, inputs }, {});
  if (aprTouched || inputs.apr === results.defaultApr) {
    return { inputs: { ...inputs, vehiclePrice: results.maxVehiclePrice }, results };
  }
  const reseeded = { ...inputs, apr: results.defaultApr };
  const again = runReverseCalc({ ...state, inputs: reseeded }, {});
  return { inputs: { ...reseeded, vehiclePrice: again.maxVehiclePrice }, results: again };
}

/** Whether the rate is user-set after this field edit: typing a rate sets it, crossing the prime term clears it. */
function nextAprTouched(state: CalculatorState, action: { field: keyof CalculationInput }, newInputs: CalculationInput): boolean {
  if (action.field === 'apr') return true;
  if (action.field === 'termMonths' &&
      crossedPrimeTerm(state.inputs.termMonths, newInputs.termMonths, state.results.primeMaxTerm)) return false;
  return state.aprTouched;
}

/**
 * Keeps the tier's lender fee inside the lender admin fee field: when the tier changes, the field
 * moves by the difference ($2,000 prime, $2,699 near-prime, $2,799 subprime on the Ontario default).
 * A fee the user typed shifts the same way, so their own amount is kept on top of the tier fee.
 * The fee raises the amount financed, which can move an untouched rate's floor and so the tier;
 * a couple of passes settle it.
 */
function applyTierLenderFee(next: CalculatorState, previousFee: number): CalculatorState {
  let state = next;
  let fee = previousFee;
  for (let pass = 0; pass < 3 && state.results.tierLenderFee !== fee; pass++) {
    const delta = state.results.tierLenderFee - fee;
    fee = state.results.tierLenderFee;
    const base = state.inputs.lenderAdminFee ?? state.results.lenderAdminFee;
    const inputs = { ...state.inputs, lenderAdminFee: Math.max(0, base + delta) };
    const settled = state.reverseMode
      ? settleReverse(state, inputs, state.aprTouched)
      : settleForward(inputs, state.aprTouched);
    state = { ...state, ...settled };
  }
  return state;
}

export function calculatorReducer(state: CalculatorState, action: CalculatorAction): CalculatorState {
  const next = reduce(state, action);
  if (next === state || action.type === 'RESET') return next;
  // A province change resets the admin fee to that province's default, which holds no tier fee.
  const resetFee = action.type === 'SET_FIELD' && action.field === 'provinceCode';
  return applyTierLenderFee(next, resetFee ? 0 : state.results.tierLenderFee);
}

function reduce(state: CalculatorState, action: CalculatorAction): CalculatorState {
  switch (action.type) {
    case 'SET_FIELD': {
      if (state.reverseMode) {
        let newInputs = { ...state.inputs, [action.field]: action.value };
        if (action.field === 'provinceCode' && typeof action.value === 'string') {
          const province = PROVINCES.find(p => p.code === action.value);
          if (province) {
            newInputs = { ...newInputs, licensingFee: province.defaultLicensingFee, lenderAdminFee: action.value === 'ON' ? 2000 : 0 };
          }
        }
        const aprTouched = nextAprTouched(state, action, newInputs);
        const settled = settleReverse(state, newInputs, aprTouched);
        return {
          ...state,
          inputs: settled.inputs,
          results: settled.results,
          adjustments: null,
          termByYear: rememberTerm(state, action, newInputs),
          downPaymentRaised: action.field === 'downPayment' ? false : state.downPaymentRaised,
          aprTouched,
        };
      }
      let newInputs = { ...state.inputs, [action.field]: action.value };
      if (action.field === 'provinceCode' && typeof action.value === 'string') {
        const province = PROVINCES.find(p => p.code === action.value);
        if (province) {
          newInputs = { ...newInputs, licensingFee: province.defaultLicensingFee, lenderAdminFee: action.value === 'ON' ? 2000 : 0 };
        }
      }
      const aprTouched = nextAprTouched(state, action, newInputs);
      const settled = settleForward(newInputs, aprTouched);
      return {
        ...state,
        inputs: settled.inputs,
        results: settled.results,
        adjustments: null,
        termByYear: rememberTerm(state, action, newInputs),
        // Editing the down payment clears the "we raised it" flag; it re-arms on the next commit.
        downPaymentRaised: action.field === 'downPayment' ? false : state.downPaymentRaised,
        aprTouched,
      };
    }

    // Fired on blur. Typing is left alone so the user can key through "5" on the way to "5000";
    // only once they leave the field do we raise a short down payment to the year's minimum.
    case 'COMMIT_DOWN_PAYMENT': {
      const required = state.results.minDownPaymentRequired;
      if (state.inputs.downPayment >= required) {
        return state.downPaymentRaised ? { ...state, downPaymentRaised: false } : state;
      }
      const newInputs = { ...state.inputs, downPayment: required };
      const settled = state.reverseMode
        ? settleReverse(state, newInputs, state.aprTouched)
        : settleForward(newInputs, state.aprTouched);
      return { ...state, ...settled, adjustments: null, downPaymentRaised: true };
    }

    case 'SET_YEAR': {
      const oldInputs = state.inputs;
      const year = action.year;
      if (year < 1990) {
        return { ...state, inputs: { ...oldInputs, vehicleYear: year }, adjustments: null };
      }

      // A new year opens at the prime lender's longest term for it (or the term the user chose for
      // that year earlier, clamped to what the year allows), and the rate re-seeds to that tier's
      // default. The down payment is left as entered: the "Min Down Required" note says what the
      // year needs, and it is only raised on blur (COMMIT_DOWN_PAYMENT).
      const yearInputs = { ...oldInputs, vehicleYear: year };
      const limits = calculateAutoLoan(yearInputs);
      const remembered = state.termByYear[year];
      const termMonths = Math.min(remembered ?? limits.primeMaxTerm, limits.maxTermAllowed);
      const withTerm = { ...yearInputs, termMonths };
      const settled = state.reverseMode
        ? settleReverse(state, withTerm, false)
        : settleForward(withTerm, false);

      const adjustments: Adjustment = {
        apr: oldInputs.apr !== settled.inputs.apr ? { from: oldInputs.apr, to: settled.inputs.apr } : null,
        termMonths: oldInputs.termMonths !== termMonths ? { from: oldInputs.termMonths, to: termMonths } : null,
        downPayment: null,
      };

      return {
        ...state,
        ...settled,
        adjustments: adjustments.apr || adjustments.termMonths ? adjustments : null,
        downPaymentRaised: state.reverseMode ? false : state.downPaymentRaised,
        aprTouched: false,
      };
    }

    case 'TOGGLE_SCHEDULE':
      return { ...state, showSchedule: !state.showSchedule, adjustments: null };

    case 'DISMISS_ADJUSTMENTS':
      return { ...state, adjustments: null };

    case 'TOGGLE_MODE': {
      if (state.reverseMode) {
        // Reverse → Forward: restore from max vehicle price
        const newInputs = { ...state.inputs, vehiclePrice: state.results.maxVehiclePrice };
        return {
          ...state,
          reverseMode: false,
          inputs: newInputs,
          results: calculateAutoLoan(newInputs),
          adjustments: null,
        };
      }
      // Forward → Reverse: seed targets from current results, clamp down to minimum
      const targetBiWeekly = toCents(state.results.biWeeklyPayment);
      const targetMonthly = toCents(state.results.monthlyPayment);
      const downPayment = Math.max(0, state.results.minDownPaymentRequired);
      const newState: CalculatorState = {
        ...state,
        reverseMode: true,
        targetBiWeeklyPayment: targetBiWeekly,
        targetMonthlyPayment: targetMonthly,
        inputs: { ...state.inputs, downPayment },
      };
      const settled = settleReverse(newState, newState.inputs, state.aprTouched);
      return { ...newState, ...settled, adjustments: null };
    }

    case 'SET_TARGET_BIWEEKLY': {
      const newMonthly = toCents((action.value * 26) / 12);
      const newState = {
        ...state,
        targetBiWeeklyPayment: action.value,
        targetMonthlyPayment: newMonthly,
      };
      const results = runReverseCalc(newState, {});
      return {
        ...newState,
        inputs: { ...state.inputs, vehiclePrice: results.maxVehiclePrice },
        results,
        adjustments: null,
      };
    }

    case 'SET_TARGET_MONTHLY': {
      const newBiWeekly = toCents((action.value * 12) / 26);
      const newState = {
        ...state,
        targetBiWeeklyPayment: newBiWeekly,
        targetMonthlyPayment: action.value,
      };
      const results = runReverseCalc(newState, {});
      return {
        ...newState,
        inputs: { ...state.inputs, vehiclePrice: results.maxVehiclePrice },
        results,
        adjustments: null,
      };
    }

    case 'RESET':
      return createInitialState(true);

    default:
      return state;
  }
}
