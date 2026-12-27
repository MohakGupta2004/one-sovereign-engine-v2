// The texts the deal story is written from. Pure functions.
import type { Case, CaseIntake } from '../../generated/prisma/client';
import { normalizeName } from '../extract/applicant-merge';
import { appraisedValue } from './calculations';
import type { StoryFacts } from './deal-story-prompt';
import type { ApplicantSummary, ExecutiveSummary, PropertySummary } from './summary.service';
import type { Template } from './template';

const EXCELLENT_CREDIT = 760;
const VERY_GOOD_CREDIT = 725;
const GOOD_CREDIT = 660;
const RUSH_DAYS = 21;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const LOAN_TYPES: Record<Template, string> = {
  PURCHASE: 'purchase',
  REFINANCE: 'refinance',
  CONSTRUCTION: 'construction',
  CONSTRUCTION_REFINANCE: 'construction refinance',
};

const PROPERTY_USES = {
  owner_occupied: 'owner occupied',
  investment: 'investment property',
  other: 'other',
  unknown: null,
};

export function hasBlankStory(caseRow: Case) {
  return !caseRow.purpose || !caseRow.useOfFunds || !caseRow.exitStrategy;
}

export function creditWords(score: number) {
  if (score >= EXCELLENT_CREDIT) return 'excellent';
  if (score >= VERY_GOOD_CREDIT) return 'very good';
  if (score >= GOOD_CREDIT) return 'good';
  return null;
}

// The calendar day in UTC, so a closing today is not counted as past.
function utcDay(date: Date) {
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return start / MS_PER_DAY;
}

export function timingText(completionDate: Date | null, appraisers: string[], today: Date) {
  const sentences: string[] = [];

  if (completionDate) {
    const daysLeft = utcDay(completionDate) - utcDay(today);
    if (daysLeft >= 0) {
      const date = completionDate.toLocaleDateString('en-US', {
        timeZone: 'UTC',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
      let sentence = `Closing is on ${date}.`;
      if (daysLeft <= RUSH_DAYS) sentence = `Rush: ${sentence}`;
      sentences.push(sentence);
    }
  }

  const names = [...new Set(appraisers)].join(' and ');
  if (names) {
    let sentence = `The appraisal was completed by ${names}`;
    // A name such as "Acme Inc." already ends the sentence.
    if (!sentence.endsWith('.')) sentence += '.';
    sentences.push(sentence);
  }

  return sentences.join(' ');
}

// Adds "label: value", or nothing when the value is not known.
function addLine(lines: string[], label: string, value: unknown) {
  if (value === null || value === undefined || value === '') return;

  let text = String(value);
  if (value instanceof Date) text = value.toISOString().slice(0, 10);
  else if (Array.isArray(value)) {
    if (value.length === 0) return;
    text = JSON.stringify(value);
  }
  lines.push(`${label}: ${text}`);
}

function addCaseLines(lines: string[], summary: ExecutiveSummary) {
  const row = summary.case;
  addLine(lines, 'Case name', row.caseName);
  addLine(lines, 'Loan type', LOAN_TYPES[summary.template]);
  addLine(lines, 'Transaction', row.transactionType);
  addLine(lines, 'Purchase type', row.purchaseType);
  addLine(lines, 'Mortgage type', row.mortgageType);
  addLine(lines, 'Completion date', row.completionDate);
  addLine(lines, 'Subject removal date', row.subjectRemovalDate);
  addLine(lines, 'Broker fee', row.serviceCost);
  addLine(lines, 'Requested loan amount', row.requestedLoanAmount);
  addLine(lines, 'Target LTV %', row.targetLtv);
  addLine(lines, 'Land LTV %', row.landLtv);
  addLine(lines, 'Cost LTV %', row.costLtv);
  addLine(lines, 'Company name', row.companyName);
  addLine(lines, 'Construction timeline', row.constructionTimeline);
  addLine(lines, 'Construction cost', row.constructionCost);
  addLine(lines, 'Construction budget', row.constructionBudget);
  addLine(lines, 'Builder projects', row.builderProjects);
  addLine(lines, 'Equity in place', row.equityInPlace);
  addLine(lines, 'Assignment fee', row.assignmentFee);
  addLine(lines, 'Purpose (already written)', row.purpose);
  addLine(lines, 'Use of funds (already written)', row.useOfFunds);
  addLine(lines, 'Exit strategy (already written)', row.exitStrategy);
}

// Until an appraisal is read, the valuation of a chat case is the borrower's own estimate.
function isBorrowerEstimate(property: PropertySummary, intake: CaseIntake | null) {
  if (property.appraiser || !intake?.propertyValue) return false;
  return Number(property.valuation) === Number(intake.propertyValue);
}

function addFigureLines(lines: string[], summary: ExecutiveSummary, intake: CaseIntake | null) {
  const figures = summary.figures;
  addLine(lines, 'Loan amount', figures.loanAmount);
  addLine(lines, 'Combined purchase price', figures.combinedPurchasePrice);
  addLine(lines, 'Combined as-completed value', figures.combinedAsCompleted);
  addLine(lines, 'Combined land value', figures.combinedLandValue);
  addLine(lines, 'Total construction costs', figures.totalConstructionCosts);
  addLine(lines, 'Mortgages staying', figures.stayingMortgages);
  addLine(lines, 'LTV of purchase price (ratio)', figures.ltvOfPurchase);
  // Both would present the borrower's estimate as an appraisal.
  if (!summary.properties.some((property) => isBorrowerEstimate(property, intake))) {
    addLine(lines, 'Combined appraised value', figures.combinedAppraised);
    addLine(lines, 'LTV of value (ratio)', figures.ltvOfValue);
  }
  addLine(lines, 'Combined yearly tax income', figures.combinedAnnualIncome);
  addLine(lines, 'Combined monthly rent', figures.combinedMonthlyRent);
}

function addPropertyLines(lines: string[], property: PropertySummary, intake: CaseIntake | null) {
  addLine(lines, 'Property', property.proposedAddress);
  addLine(lines, 'Legal description', property.legalAddress);
  addLine(lines, 'Purchase price', property.purchasePrice);
  addLine(lines, 'Deposit', property.depositGiven);
  let valuationLabel = 'Valuation';
  if (isBorrowerEstimate(property, intake)) {
    valuationLabel = "Value (the borrower's own estimate, not appraised)";
  }
  addLine(lines, valuationLabel, appraisedValue(property.valuation));
  addLine(lines, 'As-completed value', property.asCompletedValue);
  addLine(lines, 'As-completed value includes GST', property.asCompletedIncludesGst);
  addLine(lines, 'Land value', property.landValue);
  addLine(lines, 'Monthly rent', property.monthlyRent);
  addLine(lines, 'Tenant', property.tenant);
  addLine(lines, 'Appraiser', property.appraiser);
  addLine(lines, 'Description', property.description);
  addLine(lines, 'Lot size (sq ft)', property.lotSize);
  addLine(lines, 'Living space (sq ft)', property.livingSpace);
  addLine(lines, 'Year built', property.yearBuilt);
  addLine(lines, 'Bedrooms', property.bedrooms);
  addLine(lines, 'Bathrooms', property.bathrooms);
  addLine(lines, 'Existing mortgages', property.existingMortgages);
}

// A primary's net worth can come from one statement for several people.
function netWorthLabel(applicant: ApplicantSummary) {
  if (applicant.netWorthSource !== 'PNW' || applicant.secondaryApplicants.length === 0) {
    return 'Net worth';
  }
  const names = applicant.secondaryApplicants.map((other) => other.name).join(', ');
  return `Net worth (combined with ${names})`;
}

function addApplicantLines(lines: string[], applicant: ApplicantSummary) {
  addLine(lines, 'Applicant', applicant.name);
  addLine(lines, 'Assignment role', applicant.assignmentRole);
  addLine(lines, 'Credit score', applicant.creditScore);
  addLine(lines, 'Yearly tax income', applicant.annualIncome);
  addLine(lines, 'Tax year', applicant.taxYear);
  addLine(lines, netWorthLabel(applicant), applicant.netWorth);
  const linked = applicant.secondaryApplicants.map((other) => other.name).join(', ');
  addLine(lines, 'Secondary applicants linked to them', linked);
}

// Fields are named one by one, so emails, phones and ids can't slip in.
function addChatLines(lines: string[], intake: CaseIntake) {
  lines.push('What the borrower said in chat:');
  addLine(lines, 'Name', intake.fullName);
  addLine(lines, 'Situation', intake.situation);
  addLine(lines, 'Referral source', intake.referralSource);
  addLine(lines, 'Transaction', intake.transactionType);
  addLine(lines, 'Property city', intake.propertyCity);
  addLine(lines, 'Property province', intake.propertyProvince);
  addLine(lines, 'Property type', intake.propertyType);
  addLine(lines, 'Property value (their estimate)', intake.propertyValue);
  addLine(lines, 'Source of the estimate', intake.valuationSource);
  addLine(lines, 'Down payment', intake.downPayment);
  addLine(lines, 'Has a purchase contract', intake.hasPurchaseContract);
  addLine(lines, 'Subject removal date', intake.subjectRemovalDate);
  addLine(lines, 'Looking for', intake.lookingDuration);
  addLine(lines, 'Mortgages', intake.mortgages);
  addLine(lines, 'Reason to refinance', intake.refinanceReason);
  addLine(lines, 'Payments up to date', intake.paymentsUpToDate);
  addLine(lines, 'Spoke to a bank or broker', intake.spokeToBankOrBroker);
  addLine(lines, 'Bank feedback', intake.bankFeedback);
  addLine(lines, 'Can add funds', intake.canAddFunds);
  addLine(lines, 'Additional funds', intake.additionalFunds);
  addLine(lines, 'Source of additional funds', intake.additionalFundsSource);
  addLine(lines, 'Has other properties', intake.hasOtherProperties);
  addLine(lines, 'Other properties', intake.otherProperties);
  addLine(lines, 'Notes', intake.notes);
}

// Everything that is stored. Only the first step sees this.
export function storedFactsText(summary: ExecutiveSummary, intake: CaseIntake | null) {
  const lines = ['Stored case data:'];
  addCaseLines(lines, summary);
  addFigureLines(lines, summary, intake);
  for (const property of summary.properties) addPropertyLines(lines, property, intake);
  for (const applicant of summary.applicants) addApplicantLines(lines, applicant);
  if (intake) addChatLines(lines, intake);
  return lines.join('\n');
}

function addLenderPropertyLines(
  lines: string[],
  property: PropertySummary,
  intake: CaseIntake | null,
) {
  addLine(lines, 'Address', property.proposedAddress);
  addLine(lines, 'Price', property.purchasePrice);
  if (!isBorrowerEstimate(property, intake)) {
    addLine(lines, 'Appraised value', appraisedValue(property.valuation));
  }
  addLine(lines, 'As-completed value', property.asCompletedExGst);
  addLine(lines, 'Land value', property.landValue);
  addLine(lines, 'Monthly rent', property.monthlyRent);
}

function addPersonLines(lines: string[], applicant: ApplicantSummary, facts: StoryFacts) {
  addLine(lines, 'Person', applicant.name);
  addLine(lines, 'Assignment role', applicant.assignmentRole?.toLowerCase());

  const name = normalizeName(applicant.name);
  const person = facts.people.find((row) => normalizeName(row.name) === name);
  if (person) {
    addLine(lines, 'Relationship', person.relationship);
    addLine(lines, 'Work', person.work);
  }
  if (applicant.creditScore !== null) {
    addLine(lines, 'Credit', creditWords(applicant.creditScore));
  }
  if (applicant.netWorth?.greaterThan(0)) {
    addLine(lines, netWorthLabel(applicant), applicant.netWorth);
  }
}

// What the writing step sees: no credit scores, nothing doubtful, nothing from the chat.
export function lenderFactsText(
  summary: ExecutiveSummary,
  facts: StoryFacts,
  intake: CaseIntake | null,
) {
  const row = summary.case;
  const lines: string[] = [];
  addLine(lines, 'Loan type', LOAN_TYPES[summary.template]);
  addLine(lines, 'Mortgage type', row.mortgageType);
  addLine(lines, 'Purchase or refinance', row.transactionType.toLowerCase());
  addLine(lines, 'Loan amount', summary.figures.loanAmount);
  addLine(lines, 'Construction cost', summary.figures.totalConstructionCosts);
  addLine(lines, 'Construction timeline', row.constructionTimeline);
  addLine(lines, 'Equity in place', row.equityInPlace);
  addLine(lines, 'Company name', row.companyName);
  addLine(lines, 'Property use', PROPERTY_USES[facts.property_use]);

  for (const property of summary.properties) addLenderPropertyLines(lines, property, intake);
  for (const fact of facts.property_facts) addLine(lines, 'Property fact', fact);
  for (const fact of facts.deal_facts) addLine(lines, 'Deal fact', fact);
  for (const applicant of summary.applicants) addPersonLines(lines, applicant, facts);

  const income = facts.stated_household_income ?? summary.figures.combinedAnnualIncome;
  addLine(lines, 'Household income per year', income);
  addLine(lines, 'Exit', facts.stated_exit);
  return lines.join('\n');
}

// Weak credit is left out of the text, so the broker is told to disclose it.
export function weakCreditNote(applicants: ApplicantSummary[]) {
  const weak: string[] = [];
  for (const applicant of applicants) {
    const score = applicant.creditScore;
    if (score !== null && score < GOOD_CREDIT) weak.push(`${applicant.name} (${score})`);
  }
  if (weak.length === 0) return null;
  return `Credit left out of the text: ${weak.join(', ')}. Disclose it to the lender.`;
}
