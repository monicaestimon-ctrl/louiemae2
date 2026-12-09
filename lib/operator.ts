// The legal operator of the store and the creator program (decision D-14). This is the ONE place
// the business name, mailing address, support email and governing law live: the config seed
// (operatorDetails), the generated program terms and the customer-facing support copy all read
// it, and a test keeps the static /privacy and /terms pages in step. To change the address,
// edit it here, update public/privacy.html and public/terms.html (the test names the lines),
// and seed a new operatorDetails version.
import type { OperatorDetails } from './config';

export const OPERATOR = {
  legalName: 'House of Louie Mae LLC',
  tradeName: 'Louie Mae',
  address: '3813 River Sand Rd, Richmond, TX 77469',
  supportEmail: 'withlove@louiemae.com',
  jurisdiction: 'Texas',
  privacyUrl: 'https://www.louiemae.com/privacy',
  effectiveDate: 'December 8, 2026',
} as const;

export const OPERATOR_DETAILS: OperatorDetails = {
  legalName: OPERATOR.legalName,
  supportEmail: OPERATOR.supportEmail,
  supportAddress: OPERATOR.address,
  jurisdiction: OPERATOR.jurisdiction,
  privacyUrl: OPERATOR.privacyUrl,
  effectiveDate: OPERATOR.effectiveDate,
};
