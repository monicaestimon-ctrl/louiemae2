import {
  MAX_TRADE_UPLOAD_BYTES,
  OTHER_LOCATION,
  TRADE_BUSINESS_TYPES,
  tradeApplicationErrors,
  type BuyingFor,
  type TradeApplicationInput,
  type TradeBusinessType,
} from '../lib/tradeApplication';

export const BUSINESS_TYPES = TRADE_BUSINESS_TYPES;
export type BusinessType = TradeBusinessType;

/** The form draft. `region` replaces `state` for businesses outside the listed US jurisdictions. */
export type ApplicationValues = Omit<TradeApplicationInput, 'businessType' | 'buyingFor'> & {
  businessType: BusinessType | '';
  buyingFor: BuyingFor | '';
  region: string;
  evidenceFile: File | null;
  taxRequested: boolean;
  certificate: File | null;
};
export type ApplicationField = keyof ApplicationValues | '_form';

export const BLANK_APPLICATION: ApplicationValues = {
  businessType: '',
  buyingFor: '',
  businessName: '',
  contactName: '',
  city: '',
  state: '',
  region: '',
  ein: '',
  website: '',
  credential: '',
  company: '',
  workEmail: '',
  evidenceFile: null,
  expectedSpend: '',
  projectTiming: '',
  referralSource: '',
  taxRequested: false,
  certificate: null,
};

/** The fields each step collects, in the order the form shows them. */
const STEP_FIELDS: ApplicationField[][] = [
  ['businessType', 'buyingFor'],
  ['businessName', 'contactName', 'city', 'state', 'region', 'ein'],
  ['website', 'evidenceFile', 'credential', 'company', 'workEmail'],
  ['expectedSpend', 'projectTiming', 'referralSource', 'certificate'],
];

/** The location to submit: the chosen state, or what was typed for anywhere else. */
export const applicationLocation = (values: ApplicationValues) =>
  values.state === OTHER_LOCATION ? values.region.trim() : values.state;

/** Industries matching a search, by name, common job title or accepted evidence. */
export function matchBusinessTypes(search: string): BusinessType[] {
  const plain = (text: string) =>
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();
  const words = plain(search).split(/\s+/).filter(Boolean);
  return (Object.keys(BUSINESS_TYPES) as BusinessType[]).filter((type) => {
    const { l, k, evidence } = BUSINESS_TYPES[type];
    const text = plain(`${l} ${k} ${evidence}`);
    return words.every((word) => text.includes(word));
  });
}

/** The server's own rules, applied before changing steps or uploading. `onFile` counts a document already saved. */
export function applicationErrors(
  values: ApplicationValues,
  step?: number,
  onFile = false
): Partial<Record<ApplicationField, string>> {
  const { state, ...found } = tradeApplicationErrors(
    { ...values, state: applicationLocation(values) },
    onFile || !!values.evidenceFile
  );
  const errors: Partial<Record<ApplicationField, string>> = { ...found };
  if (state) {
    if (values.state === OTHER_LOCATION)
      errors.region = 'Enter the state, province or territory and the country.';
    else errors.state = state;
  }
  for (const field of ['evidenceFile', 'certificate'] as const) {
    const file = field === 'certificate' && !values.taxRequested ? null : values[field];
    if (file) {
      const problem = fileProblem(file);
      if (problem) errors[field] = problem;
    }
  }
  if (step === undefined) return errors;
  return Object.fromEntries(
    Object.entries(errors).filter(([field]) =>
      STEP_FIELDS[step]?.includes(field as ApplicationField)
    )
  );
}

export function fileProblem(file: File): string | null {
  if (file.size > MAX_TRADE_UPLOAD_BYTES) return 'Use a file no larger than 10 MB.';
  if (file.type && !/^(application\/pdf|image\/)/.test(file.type)) return 'Use a PDF or a photo.';
  return null;
}
