import { describe, expect, it } from 'bun:test';

import { Prisma } from '../src/generated/prisma/client';
import {
  type LoanSettings,
  type PropertyFacts,
  asCompletedExGst,
  buildingAge,
  calculateFigures,
  constructionTotal,
  netWorthFromTotals,
  propertyLoan,
  yearlyRent,
} from '../src/modules/summary/calculations';
import { getTemplate } from '../src/modules/summary/template';

function money(value: number) {
  return new Prisma.Decimal(value);
}

function settings(changes: Partial<LoanSettings>): LoanSettings {
  return {
    template: 'PURCHASE',
    targetLtv: null,
    landLtv: null,
    costLtv: null,
    requestedLoanAmount: null,
    constructionCost: null,
    constructionBudget: [],
    ...changes,
  };
}

function property(changes: Partial<PropertyFacts>): PropertyFacts {
  return {
    purchasePrice: null,
    valuation: 'TBC',
    asCompletedValue: null,
    asCompletedIncludesGst: null,
    landValue: null,
    existingMortgages: [],
    ...changes,
  };
}

function first(balance: number | null, staysInPlace: boolean | null) {
  return { position: 'FIRST' as const, lender: 'RBC', balance, staysInPlace };
}

describe('template', () => {
  it('comes from the transaction type and the construction flag', () => {
    expect(getTemplate('PURCHASE', false)).toBe('PURCHASE');
    expect(getTemplate('REFINANCE', false)).toBe('REFINANCE');
    expect(getTemplate('PURCHASE', true)).toBe('CONSTRUCTION');
    expect(getTemplate('REFINANCE', true)).toBe('CONSTRUCTION_REFINANCE');
  });
});

describe('calculations', () => {
  it('works out a purchase loan from the target LTV', () => {
    const figures = calculateFigures(settings({ targetLtv: money(65) }), [
      property({ purchasePrice: money(1_150_000), valuation: '1200000' }),
    ]);

    expect(figures.loanAmount?.toString()).toBe('747500');
    expect(figures.loanSource).toBe('TARGET_LTV');
    expect(figures.ltvOfPurchase?.toString()).toBe('0.65');
    expect(figures.ltvOfValue?.toString()).toBe('0.6229');
    expect(figures.missing).toEqual([]);
  });

  it('combines properties into one LTV', () => {
    const values = [14_700_000, 2_803_000, 2_045_000];
    const properties = values.map((value) => property({ valuation: String(value) }));
    const loan = 10_500_000 + 1_323_000 + 1_263_000;

    const figures = calculateFigures(
      settings({ template: 'REFINANCE', requestedLoanAmount: money(loan) }),
      properties,
    );

    expect(figures.combinedAppraised?.toString()).toBe('19548000');
    expect(figures.loanSource).toBe('ENTERED');
    expect(figures.ltvOfValue?.toString()).toBe('0.6694');
    expect(figures.ltvOfPurchase).toBeNull();
  });

  it('takes the staying mortgage off a refinance loan, never below 0', () => {
    const facts = property({
      valuation: '2045000',
      existingMortgages: [first(1_263_000, true), first(500_000, false)],
    });

    expect(propertyLoan(facts, money(75))?.toString()).toBe('270750');
    expect(propertyLoan(facts, money(50))?.toString()).toBe('0');

    const figures = calculateFigures(settings({ template: 'REFINANCE', targetLtv: money(75) }), [
      facts,
    ]);
    expect(figures.loanAmount?.toString()).toBe('270750');
    expect(figures.stayingMortgages?.toString()).toBe('1263000');
    expect(figures.ltvOfValue?.toString()).toBe('0.75');
  });

  it('cannot finish a refinance while a mortgage is undecided', () => {
    const figures = calculateFigures(
      settings({ template: 'REFINANCE', targetLtv: money(75), requestedLoanAmount: money(100) }),
      [property({ valuation: '1000000', existingMortgages: [first(400_000, null)] })],
    );

    expect(figures.loanSource).toBe('ENTERED');
    expect(figures.stayingMortgages).toBeNull();
    expect(figures.ltvOfValue).toBeNull();
    expect(figures.missing).toEqual(['whether the 1st mortgage stays or is paid out']);
  });

  it('says when a refinance has no mortgage recorded, but still works out the loan', () => {
    const figures = calculateFigures(settings({ template: 'REFINANCE', targetLtv: money(75) }), [
      property({ valuation: '1000000' }),
    ]);
    expect(figures.loanAmount?.toString()).toBe('750000');
    expect(figures.missing).toEqual(['existing mortgages (none recorded)']);
  });

  it('reports a staying mortgage without a balance', () => {
    const figures = calculateFigures(settings({ template: 'REFINANCE', targetLtv: money(75) }), [
      property({ valuation: '1000000', existingMortgages: [first(null, true)] }),
    ]);

    expect(figures.loanAmount).toBeNull();
    expect(figures.missing).toEqual(['the balance of the 1st mortgage']);
  });

  it('works out a construction loan from land and costs', () => {
    const figures = calculateFigures(
      settings({
        template: 'CONSTRUCTION',
        landLtv: money(75),
        costLtv: money(75),
        constructionCost: money(23_810_790),
      }),
      [property({ landValue: money(12_125_000), asCompletedValue: money(40_000_000) })],
    );

    expect(figures.loanAmount?.toString()).toBe('26951842.5');
    expect(figures.loanSource).toBe('LAND_AND_COST');
    expect(figures.valueBasis).toBe('AS_COMPLETED');
    expect(figures.ltvOfValue?.toString()).toBe('0.6738');
  });

  it('does not fall back to the target LTV when land and cost LTV lack an input', () => {
    const figures = calculateFigures(
      settings({
        template: 'CONSTRUCTION',
        landLtv: money(75),
        costLtv: money(75),
        targetLtv: money(60),
      }),
      [property({ asCompletedValue: money(1_000_000) })],
    );

    expect(figures.loanAmount).toBeNull();
    expect(figures.missing).toEqual(['land value', 'construction costs']);
  });

  it('uses the as-completed value when land and cost LTV are not set', () => {
    const figures = calculateFigures(
      settings({ template: 'CONSTRUCTION_REFINANCE', targetLtv: money(70) }),
      [property({ asCompletedValue: money(1_050_000), asCompletedIncludesGst: true })],
    );

    expect(figures.combinedAsCompleted?.toString()).toBe('1000000');
    expect(figures.loanAmount?.toString()).toBe('700000');
  });

  it('gives no combined value when one property lacks it', () => {
    const figures = calculateFigures(settings({ targetLtv: money(65) }), [
      property({ purchasePrice: money(500_000), valuation: '600000' }),
      property({}),
    ]);

    expect(figures.combinedPurchasePrice).toBeNull();
    expect(figures.combinedAppraised).toBeNull();
    expect(figures.loanAmount).toBeNull();
    expect(figures.missing).toEqual(['purchase price', 'appraised value']);
  });

  it('gives nothing for a case without properties', () => {
    const figures = calculateFigures(settings({}), []);

    expect(figures.combinedAppraised).toBeNull();
    expect(figures.stayingMortgages).toBeNull();
    expect(figures.missing).toContain('a property');
    expect(figures.missing).toContain('target LTV');
  });

  it('takes GST out of an as-completed value only when it is included', () => {
    expect(asCompletedExGst(money(3_700_000), true)?.toString()).toBe('3523809.52');
    expect(asCompletedExGst(money(3_700_000), null)?.toString()).toBe('3700000');
    expect(asCompletedExGst(null, true)).toBeNull();
  });

  it('adds up the budget only when no total is stated', () => {
    const budget = [
      { item: 'Framing', cost: 100.1 },
      { item: 'Roof', cost: 200.2 },
    ];

    expect(constructionTotal(null, budget)?.toString()).toBe('300.3');
    expect(constructionTotal(money(500), budget)?.toString()).toBe('500');
    expect(constructionTotal(null, [])).toBeNull();
  });

  it('works out age, yearly rent and net worth', () => {
    expect(buildingAge(2021, 1995, 'PURCHASE')).toBe(26);
    expect(buildingAge(2021, 2023, 'REFINANCE')).toBe(0);
    expect(buildingAge(2021, null, 'PURCHASE')).toBeNull();
    expect(buildingAge(2021, 1995, 'CONSTRUCTION')).toBe(0);
    expect(yearlyRent(money(2500))?.toString()).toBe('30000');
    expect(netWorthFromTotals(money(4_361_000), money(1_533_000))?.toString()).toBe('2828000');
    expect(netWorthFromTotals(money(1), null)).toBeNull();
  });
});
