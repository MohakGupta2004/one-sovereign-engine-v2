// All the money maths of the executive summary. Pure functions, Prisma.Decimal only.
import { Prisma } from '../../generated/prisma/client';
import type { BudgetItem, Mortgage } from '../extract/extract.schemas';
import { type Template, isConstructionTemplate, isRefinanceTemplate } from './template';

type Decimal = Prisma.Decimal;

const MONEY_PLACES = 2;
const RATIO_PLACES = 4;
const GST_FACTOR = '1.05';
const MONTHS_PER_YEAR = 12;

export type PropertyFacts = {
  purchasePrice: Decimal | null;
  // The stored text: a plain number, or TBC.
  valuation: string;
  asCompletedValue: Decimal | null;
  asCompletedIncludesGst: boolean | null;
  landValue: Decimal | null;
  existingMortgages: Mortgage[];
};

export type LoanSettings = {
  template: Template;
  targetLtv: Decimal | null;
  landLtv: Decimal | null;
  costLtv: Decimal | null;
  requestedLoanAmount: Decimal | null;
  constructionCost: Decimal | null;
  constructionBudget: BudgetItem[];
};

export type LoanSource = 'TARGET_LTV' | 'LAND_AND_COST' | 'ENTERED';

type Totals = {
  combinedPurchasePrice: Decimal | null;
  combinedAppraised: Decimal | null;
  combinedAsCompleted: Decimal | null;
  combinedLandValue: Decimal | null;
  totalConstructionCosts: Decimal | null;
  stayingMortgages: Decimal | null;
};

export type Figures = Totals & {
  loanAmount: Decimal | null;
  loanSource: LoanSource | null;
  ltvOfPurchase: Decimal | null;
  ltvOfValue: Decimal | null;
  valueBasis: 'APPRAISED' | 'AS_COMPLETED';
  missing: string[];
};

function roundMoney(value: Decimal): Decimal {
  return value.toDecimalPlaces(MONEY_PLACES);
}

function percentOf(value: Decimal, percent: Decimal): Decimal {
  return roundMoney(value.times(percent).dividedBy(100));
}

// Null when there are no values or any one of them is unknown.
export function sumAll(values: (Decimal | null)[]): Decimal | null {
  if (values.length === 0) return null;

  let total = new Prisma.Decimal(0);
  for (const value of values) {
    if (value === null) return null;
    total = total.plus(value);
  }
  return total;
}

// Adds what is known. Null when nothing is.
export function sumKnown(values: (Decimal | null)[]): Decimal | null {
  const known: Decimal[] = [];
  for (const value of values) {
    if (value !== null) known.push(value);
  }
  return sumAll(known);
}

export function appraisedValue(valuation: string): Decimal | null {
  const value = Number(valuation);
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Prisma.Decimal(valuation);
}

export function asCompletedExGst(value: Decimal | null, includesGst: boolean | null) {
  if (value === null) return null;
  if (includesGst !== true) return value;
  return roundMoney(value.dividedBy(GST_FACTOR));
}

// Total balance of the mortgages that stay. Null when one of them is not decided or has no balance.
export function stayingBalance(mortgages: Mortgage[]): Decimal | null {
  let total = new Prisma.Decimal(0);
  for (const mortgage of mortgages) {
    if (mortgage.staysInPlace === null) return null;
    if (!mortgage.staysInPlace) continue;
    if (mortgage.balance === null) return null;
    total = total.plus(mortgage.balance);
  }
  return total;
}

export function constructionTotal(cost: Decimal | null, budget: BudgetItem[]): Decimal | null {
  if (cost !== null) return cost;
  return sumAll(budget.map((line) => new Prisma.Decimal(line.cost)));
}

// Refinance: what one property can borrow on top of the mortgages that stay on it.
export function propertyLoan(property: PropertyFacts, targetLtv: Decimal | null): Decimal | null {
  const value = appraisedValue(property.valuation);
  const staying = stayingBalance(property.existingMortgages);
  if (targetLtv === null || value === null || staying === null) return null;

  const loan = percentOf(value, targetLtv).minus(staying);
  if (loan.isNegative()) return new Prisma.Decimal(0);
  return loan;
}

export function buildingAge(year: number, yearBuilt: number | null, template: Template) {
  if (isConstructionTemplate(template)) return 0;
  if (yearBuilt === null) return null;
  return Math.max(year - yearBuilt, 0);
}

export function yearlyRent(monthlyRent: Decimal | null): Decimal | null {
  if (monthlyRent === null) return null;
  return monthlyRent.times(MONTHS_PER_YEAR);
}

export function netWorthFromTotals(assets: Decimal | null, liabilities: Decimal | null) {
  if (assets === null || liabilities === null) return null;
  return assets.minus(liabilities);
}

// (loan + staying mortgages) / value, as a ratio such as 0.6694.
export function loanToValue(
  loan: Decimal | null,
  staying: Decimal | null,
  value: Decimal | null,
): Decimal | null {
  if (loan === null || staying === null || value === null || value.isZero()) return null;
  return loan.plus(staying).dividedBy(value).toDecimalPlaces(RATIO_PLACES);
}

function usesLandAndCost(settings: LoanSettings): boolean {
  if (!isConstructionTemplate(settings.template)) return false;
  return settings.landLtv !== null && settings.costLtv !== null;
}

// The loan worked out from the percentages. Null when a percentage or an input is missing.
function calculatedLoan(
  settings: LoanSettings,
  properties: PropertyFacts[],
  totals: Totals,
): Decimal | null {
  const { template, targetLtv, landLtv, costLtv } = settings;

  if (usesLandAndCost(settings)) {
    const land = totals.combinedLandValue;
    const costs = totals.totalConstructionCosts;
    if (land === null || costs === null) return null;
    return percentOf(land, landLtv!).plus(percentOf(costs, costLtv!));
  }

  if (targetLtv === null) return null;
  if (template === 'PURCHASE') {
    if (totals.combinedPurchasePrice === null) return null;
    return percentOf(totals.combinedPurchasePrice, targetLtv);
  }
  if (template === 'REFINANCE') {
    return sumAll(properties.map((property) => propertyLoan(property, targetLtv)));
  }
  if (totals.combinedAsCompleted === null) return null;
  return percentOf(totals.combinedAsCompleted, targetLtv);
}

const POSITION_NAMES = { FIRST: '1st', SECOND: '2nd', OTHER: 'other' };

function addOnce(list: string[], phrase: string) {
  if (!list.includes(phrase)) list.push(phrase);
}

function addMortgageQuestions(missing: string[], properties: PropertyFacts[]) {
  for (const property of properties) {
    for (const mortgage of property.existingMortgages) {
      const name = `${POSITION_NAMES[mortgage.position]} mortgage`;
      if (mortgage.staysInPlace === null) {
        addOnce(missing, `whether the ${name} stays or is paid out`);
      } else if (mortgage.staysInPlace && mortgage.balance === null) {
        addOnce(missing, `the balance of the ${name}`);
      }
    }
  }
}

function addLoanInputs(missing: string[], settings: LoanSettings, totals: Totals) {
  const { template, targetLtv } = settings;

  if (usesLandAndCost(settings)) {
    if (totals.combinedLandValue === null) addOnce(missing, 'land value');
    if (totals.totalConstructionCosts === null) addOnce(missing, 'construction costs');
    return;
  }

  if (targetLtv === null) {
    if (isConstructionTemplate(template)) addOnce(missing, 'target LTV, or land and cost LTV');
    else addOnce(missing, 'target LTV');
  }
  if (template === 'PURCHASE' && totals.combinedPurchasePrice === null) {
    addOnce(missing, 'purchase price');
  }
  if (template === 'REFINANCE' && totals.combinedAppraised === null) {
    addOnce(missing, 'appraised value');
  }
  if (isConstructionTemplate(template) && totals.combinedAsCompleted === null) {
    addOnce(missing, 'as-completed value');
  }
}

// Plain phrases naming what would complete the loan and the LTV.
function findMissing(
  settings: LoanSettings,
  properties: PropertyFacts[],
  totals: Totals,
  figures: { loanAmount: Decimal | null; loanSource: LoanSource | null },
): string[] {
  const missing: string[] = [];
  if (properties.length === 0) missing.push('a property');

  // An entered amount completes the loan, unless percentages were set and could not be used.
  const percentSet =
    settings.targetLtv !== null || settings.landLtv !== null || settings.costLtv !== null;
  const notUsed = percentSet && figures.loanSource === 'ENTERED';
  if (figures.loanAmount === null || notUsed) addLoanInputs(missing, settings, totals);

  if (settings.template === 'PURCHASE' && totals.combinedPurchasePrice === null) {
    addOnce(missing, 'purchase price');
  }
  if (isConstructionTemplate(settings.template)) {
    if (totals.combinedAsCompleted === null) addOnce(missing, 'as-completed value');
  } else if (totals.combinedAppraised === null) {
    addOnce(missing, 'appraised value');
  }
  // No mortgages counts as 0, which is wrong when the statement was just never added. So say it.
  if (isRefinanceTemplate(settings.template)) {
    if (properties.some((property) => property.existingMortgages.length === 0)) {
      addOnce(missing, 'existing mortgages (none recorded)');
    }
  }
  addMortgageQuestions(missing, properties);
  return missing;
}

export function calculateFigures(settings: LoanSettings, properties: PropertyFacts[]): Figures {
  const { template } = settings;

  const completedValues = properties.map((property) =>
    asCompletedExGst(property.asCompletedValue, property.asCompletedIncludesGst),
  );
  const totals: Totals = {
    combinedPurchasePrice: sumAll(properties.map((property) => property.purchasePrice)),
    combinedAppraised: sumAll(properties.map((property) => appraisedValue(property.valuation))),
    combinedAsCompleted: sumAll(completedValues),
    combinedLandValue: sumAll(properties.map((property) => property.landValue)),
    totalConstructionCosts: constructionTotal(
      settings.constructionCost,
      settings.constructionBudget,
    ),
    stayingMortgages: sumAll(
      properties.map((property) => stayingBalance(property.existingMortgages)),
    ),
  };

  let loanAmount = calculatedLoan(settings, properties, totals);
  let loanSource: LoanSource | null = null;
  if (loanAmount !== null) {
    loanSource = usesLandAndCost(settings) ? 'LAND_AND_COST' : 'TARGET_LTV';
  } else if (settings.requestedLoanAmount !== null) {
    loanAmount = settings.requestedLoanAmount;
    loanSource = 'ENTERED';
  }

  let ltvOfPurchase: Decimal | null = null;
  if (template === 'PURCHASE') {
    ltvOfPurchase = loanToValue(loanAmount, totals.stayingMortgages, totals.combinedPurchasePrice);
  }

  const isConstruction = isConstructionTemplate(template);
  const basis = isConstruction ? totals.combinedAsCompleted : totals.combinedAppraised;

  return {
    ...totals,
    loanAmount,
    loanSource,
    ltvOfPurchase,
    ltvOfValue: loanToValue(loanAmount, totals.stayingMortgages, basis),
    valueBasis: isConstruction ? 'AS_COMPLETED' : 'APPRAISED',
    missing: findMissing(settings, properties, totals, { loanAmount, loanSource }),
  };
}
