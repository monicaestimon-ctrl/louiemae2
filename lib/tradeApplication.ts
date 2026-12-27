// The House trade application: one contract shared by the form, the server and staff review.

/** Existing codes keep their meaning; saved applications are never re-coded. */
export const TRADE_BUSINESS_TYPES = {
  design: {
    l: 'Interior design and decorating',
    evidence: 'Studio portfolio, business site or professional directory',
    k: 'interior designer decorator studio',
  },
  arch: {
    l: 'Architecture and design firms',
    evidence: 'Firm profile, staff listing or professional registration',
    k: 'architect landscape firm',
  },
  re: {
    l: 'Home staging and real estate',
    evidence: 'Staging portfolio, brokerage profile or active listing',
    k: 'stager realtor agent broker model home',
  },
  build: {
    l: 'Builders, contractors and remodelers',
    evidence: 'Company site with projects or contractor registration',
    k: 'home builder construction renovation general contractor',
  },
  dev: {
    l: 'Developers and multifamily housing',
    evidence: 'Development project page or company authorization',
    k: 'apartment condo student senior housing development',
  },
  propmgmt: {
    l: 'Property management',
    evidence: 'Management company profile or managed property portfolio',
    k: 'property manager hoa landlord leasing',
  },
  hotel: {
    l: 'Hotels, resorts and lodging',
    evidence: 'Property site and your connection to the operator',
    k: 'hospitality inn motel bed and breakfast boutique hotel',
  },
  rental: {
    l: 'Vacation and short-term rentals',
    evidence: 'Active property listing plus evidence that you host or manage it',
    k: 'airbnb vrbo host str cabin',
  },
  hosp: {
    l: 'Restaurants, cafés, bars and venues',
    evidence: 'Venue site, business listing or operating permit',
    k: 'restaurant cafe coffee bar event wedding hospitality winery',
  },
  office: {
    l: 'Offices and other commercial spaces',
    evidence: 'Business domain, company directory or workplace purchasing authorization',
    k: 'workplace coworking medical clinic salon spa church school',
  },
  pm: {
    l: 'Procurement and project management',
    evidence: 'Company email or authorization identifying the client and project',
    k: 'project manager purchasing agent ffe ff&e buyer',
  },
  retail: {
    l: 'Furniture retailers and resellers',
    evidence: 'Business storefront and evidence of resale activity',
    k: 'retailer shop store boutique reseller',
  },
  other: {
    l: 'Other professional business',
    evidence: 'Business description, project and a supporting business link or document',
    k: 'something else not listed',
  },
} as const;
export type TradeBusinessType = keyof typeof TRADE_BUSINESS_TYPES;

export const BUYING_FOR = {
  own: 'My own business',
  clients: 'Clients',
  employer: 'My employer',
  resale: 'Resale',
} as const;
export type BuyingFor = keyof typeof BUYING_FOR;

export const EXPECTED_SPEND = [
  'Under $5,000',
  '$5,000 to $25,000',
  '$25,000 to $100,000',
  'Over $100,000',
  'Not sure yet',
];
export const PROJECT_TIMING = [
  'Within 30 days',
  '1 to 3 months',
  '3 to 6 months',
  'More than 6 months',
  'Ongoing projects',
];

export const US_JURISDICTIONS =
  'Alabama,Alaska,Arizona,Arkansas,California,Colorado,Connecticut,Delaware,District of Columbia,Florida,Georgia,Hawaii,Idaho,Illinois,Indiana,Iowa,Kansas,Kentucky,Louisiana,Maine,Maryland,Massachusetts,Michigan,Minnesota,Mississippi,Missouri,Montana,Nebraska,Nevada,New Hampshire,New Jersey,New Mexico,New York,North Carolina,North Dakota,Ohio,Oklahoma,Oregon,Pennsylvania,Rhode Island,South Carolina,South Dakota,Tennessee,Texas,Utah,Vermont,Virginia,Washington,West Virginia,Wisconsin,Wyoming'.split(
    ','
  );
export const OTHER_LOCATION = 'Other';

export const MAX_TRADE_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Session key holding the route a buyer applied from, so approval can return them to it. */
export const APPLY_RETURN_KEY = 'hol:apply-return';
/** Accept an exact public product option or a plain House route, never an external URL. */
export function tradeReturnRoute(route: unknown): string | undefined {
  if (typeof route !== 'string' || route.length > 120) return undefined;
  if (/^p\/\d{1,16}\?product=[A-Za-z0-9_-]+&option=[A-Za-z0-9_-]+$/.test(route)) return route;
  if (!/^(?:p\/\d{1,16}|[a-z]+(?:\/[A-Za-z0-9_-]+)?)$/.test(route)) return undefined;
  return ['welcome', 'trade', 'admin', 'account', 'home'].includes(route.split('/')[0])
    ? undefined
    : route;
}

/** A number written the way a Social Security number is. We never collect one. */
export const looksLikeSsn = (text: string) => /(?<!\d)\d{3}[- ]\d{2}[- ]\d{4}(?!\d)/.test(text);

/** The link for a site address, or null for a social handle or anything that isn't a web page. */
export function evidenceHref(value: string): string | null {
  const text = value.trim();
  if (!text || /\s/.test(text) || text.startsWith('@')) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) && !url.username && /[^.]\.[^.]/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export type TradeApplicationInput = {
  businessType: string;
  buyingFor: string;
  businessName: string;
  contactName: string;
  city: string;
  state: string;
  ein: string;
  website: string;
  credential: string;
  company: string;
  workEmail: string;
  expectedSpend: string;
  projectTiming: string;
  referralSource: string;
};
export type TradeApplicationErrors = Partial<Record<keyof TradeApplicationInput, string>>;

// Object.hasOwn is newer than the ES2021 library Convex compiles against.
const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

/** One set of rules for the form and the server. `hasFile` is true when a document is attached. */
export function tradeApplicationErrors(
  a: TradeApplicationInput,
  hasFile: boolean
): TradeApplicationErrors {
  const errors: TradeApplicationErrors = {};
  const need = (field: keyof TradeApplicationInput, max: number, message: string) => {
    if (!a[field].trim() || a[field].length > max) errors[field] = message;
  };
  if (!hasOwn(TRADE_BUSINESS_TYPES, a.businessType))
    errors.businessType = 'Choose your business type.';
  if (!hasOwn(BUYING_FOR, a.buyingFor)) errors.buyingFor = 'Choose who you are buying for.';
  need('businessName', 200, 'Enter your business name (up to 200 characters).');
  need('contactName', 120, 'Enter a contact name (up to 120 characters).');
  need('city', 100, 'Enter the city where the business is based.');
  need('state', 100, 'Choose the state, or enter the location.');
  if (a.state.trim() === OTHER_LOCATION)
    errors.state = 'Enter the state, province or territory and the country.';
  if (a.ein.trim() && !/^\d{2}-?\d{7}$/.test(a.ein.trim()))
    errors.ein = 'Enter the 9-digit EIN, written 12-3456789, or leave it blank.';

  const link = a.website.trim();
  const email = a.workEmail.trim();
  if (link && (link.length > 300 || !(evidenceHref(link) || /^@[\w.]{2,60}$/.test(link))))
    errors.website =
      'Enter a web address such as yourbusiness.com, or a business handle such as @yourbusiness.';
  else if (!link && !hasFile && !(a.businessType === 'pm' && email))
    errors.website =
      a.businessType === 'pm'
        ? 'Add a link, a document or your company email.'
        : 'Add a link or upload a document that shows the business.';
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    errors.workEmail = 'Enter a valid company email.';
  need('credential', 500, 'Tell us how you are connected to the business (up to 500 characters).');
  if (a.company.length > 200) errors.company = 'Use up to 200 characters.';
  else if (a.businessType === 'pm' && !a.company.trim())
    errors.company = 'Enter the client or company you are buying for.';

  if (a.expectedSpend && !EXPECTED_SPEND.includes(a.expectedSpend))
    errors.expectedSpend = 'Choose an option from the list.';
  if (a.projectTiming && !PROJECT_TIMING.includes(a.projectTiming))
    errors.projectTiming = 'Choose an option from the list.';
  if (a.referralSource.length > 200) errors.referralSource = 'Use up to 200 characters.';
  for (const field of Object.keys(a) as (keyof TradeApplicationInput)[])
    if (looksLikeSsn(a[field]))
      errors[field] = 'Remove the Social Security number. We never ask for one.';
  return errors;
}
