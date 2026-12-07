/**
 * Activity monitoring: which paths are recorded, and the readable name of each.
 *
 * Only pages of the customer app (seller / organization / agency) are recorded; sign-in,
 * sign-up, OAuth callbacks and the admin / account manager consoles never are. A path not in
 * the list is still recorded when it looks like an app path, under its own last segment, so a
 * new page shows up without a code change here (just with a plainer name).
 */

/** Paths never recorded (public pages, OAuth hand-offs, staff consoles). */
const IGNORED_PREFIXES = [
  '/sign-in', '/sign-up', '/account-setup', '/forgot-password', '/reset-password', '/accept-invite',
  '/callback-ads', '/callbackads', '/callbacksp', '/google-drive-callback',
  '/manage-user', '/manage-agencies', '/email-logs', '/ai-health', '/account-managers', '/user-activity',
  '/my-accounts',
];

/** Longest matching prefix wins. */
const PAGE_LABELS: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/onboarding-user': 'Onboarding',
  '/sample-preview': 'Sample preview',
  '/user-accounts': 'Manage Clients',
  '/agency-overview': 'Agency overview',
  '/campaign': 'Campaigns',
  '/portfolio': 'Portfolios',
  '/product-ads-list': 'Product Ads',
  '/product-list': 'Product List',
  '/ad-groups': 'Ad Groups',
  '/keyword-report': 'Keyword Report',
  '/keyword-search-terms-report': 'Search Terms Report',
  '/product-audience-targeting': 'Product Targeting',
  '/product-target-search-term': 'Product Target Search Terms',
  '/product-details': 'Product Details',
  '/recommendation-alerts': 'Recommendation & Alerts',
  '/add-amazon-account': 'Add Amazon Account',
  '/setting': 'Settings',
  '/profile': 'Profile',
  '/subscription-plan': 'Subscription Plan',
  '/subscription': 'Subscription',
  '/support': 'Support',
  '/book-a-call': 'Book a Call',
  '/application-logs/central-log': 'Central Log',
  '/application-logs/system-error-log': 'System Error Log',
  '/ai-strategies': 'AI Strategies',
  '/automation/ai-strategies': 'AI Strategies',
  '/automation/rule-book': 'Rule Book',
  '/automation/stock-rules': 'Stock Rules',
  '/automation/autopilot': 'Autopilot',
  '/automation/day-parting': 'Day Parting',
  '/history': 'History',
  '/profit': 'Profit',
  '/b-mate': 'B Mate',
  '/keyword-management/keyword-harvesting': 'Keyword Harvesting',
  '/keyword-management/keyword-harvesting/keyword-targeting': 'Keyword Harvesting: Keywords',
  '/keyword-management/keyword-harvesting/negative-keyword-targeting': 'Keyword Harvesting: Negatives',
  '/keyword-management/keyword-harvesting/manage-negatives': 'Manage Negatives',
  '/keyword-management/keyword-harvesting/automation': 'Keyword Harvesting: Automation',
  '/keyword-management/keyword-targeting': 'Keyword Targeting',
  '/advertisement-report': 'Advertisement Report',
  '/placement': 'Placement',
};

const PREFIXES = Object.keys(PAGE_LABELS).sort((a, b) => b.length - a.length);
const PATH_PATTERN = /^\/[A-Za-z0-9\-_/.]*$/;
export const MAX_PATH_LENGTH = 200;

/** Path without query, hash and trailing slash; null when it is not a plain app path. */
export function normaliseActivityPath(raw: unknown): string | null {
  const clean = String(raw ?? '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  if (clean.length > MAX_PATH_LENGTH || !PATH_PATTERN.test(clean)) return null;
  return clean;
}

const startsWithSegment = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** True for a customer-app page that should be recorded. */
export function isTrackedPath(path: string | null): path is string {
  if (!path || path === '/') return false;
  return !IGNORED_PREFIXES.some((p) => startsWithSegment(path, p));
}

/** Readable page name: "Keyword Report", or the last path segment for a page not listed. */
export function pageLabel(path: string): string {
  const prefix = PREFIXES.find((p) => startsWithSegment(path, p));
  if (prefix) return PAGE_LABELS[prefix]!;
  const last = path.split('/').filter(Boolean).pop() ?? path;
  const words = last.replace(/[-_]+/g, ' ').trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 100) || path;
}
