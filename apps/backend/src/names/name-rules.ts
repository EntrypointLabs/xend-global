/**
 * What a Prydd Name may be.
 *
 * A name is a DNS label (`tolu.prydd.co`) and an SNS label (`tolu.prydd.sol`)
 * at once, so it takes the stricter of the two: lowercase letters, digits and
 * single hyphens, never at either end.
 */

export const NAME_MIN_LENGTH = 3;
export const NAME_MAX_LENGTH = 20;

const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Labels the website, the product or the team already uses or may use, so a
 * Consumer can never hold `pay.prydd.co` or `support.prydd.sol`.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'about',
  'account',
  'accounts',
  'admin',
  'administrator',
  'api',
  'app',
  'apps',
  'assets',
  'auth',
  'billing',
  'blog',
  'business',
  'card',
  'cards',
  'cash',
  'cdn',
  'checkout',
  'console',
  'contact',
  'dashboard',
  'dev',
  'developer',
  'developers',
  'docs',
  'download',
  'earn',
  'email',
  'faq',
  'help',
  'home',
  'info',
  'invest',
  'invite',
  'jobs',
  'leaderboard',
  'legal',
  'login',
  'mail',
  'media',
  'merchant',
  'merchants',
  'news',
  'official',
  'ops',
  'pay',
  'payments',
  'press',
  'privacy',
  'recover',
  'recovery',
  'root',
  'sandbox',
  'security',
  'send',
  'settings',
  'shop',
  'signin',
  'signup',
  'staging',
  'status',
  'store',
  'support',
  'team',
  'terms',
  'test',
  'tools',
  'verify',
  'wallet',
  'web',
  'webhook',
  'webhooks',
  'www',
]);

/**
 * Fragments no name may contain anywhere, hyphens ignored, so nobody passes
 * as Prydd or its staff.
 */
const BRAND_FRAGMENTS: readonly string[] = [
  'prydd',
  'xend',
  'support',
  'official',
  'admin',
];

/**
 * Words refused as a whole name or as one hyphen-separated part of it. Not as
 * a substring: that would refuse real names like Shittu or Nazir. Support can
 * release anything this misses.
 */
const BLOCKED_WORDS: ReadonlySet<string> = new Set([
  'scam',
  'scammer',
  'fraud',
  'fuck',
  'shit',
  'cunt',
  'nigger',
  'nigga',
  'faggot',
  'rape',
  'rapist',
  'nazi',
  'hitler',
]);

export type NameRejection =
  | 'too_short'
  | 'too_long'
  | 'invalid_characters'
  | 'reserved'
  | 'blocked';

/** Folds what a Consumer typed into the form names are stored in. */
export function normalizeName(input: string): string {
  return input.trim().toLowerCase();
}

/** Null when `name` (already normalized) is allowed. */
export function checkName(name: string): NameRejection | null {
  if (name.length < NAME_MIN_LENGTH) return 'too_short';
  if (name.length > NAME_MAX_LENGTH) return 'too_long';
  if (!LABEL.test(name)) return 'invalid_characters';
  if (RESERVED_NAMES.has(name)) return 'reserved';
  const squashed = name.replaceAll('-', '');
  if (BRAND_FRAGMENTS.some((fragment) => squashed.includes(fragment))) {
    return 'blocked';
  }
  if (
    BLOCKED_WORDS.has(squashed) ||
    name.split('-').some((part) => BLOCKED_WORDS.has(part))
  ) {
    return 'blocked';
  }
  return null;
}

export const NAME_REJECTION_MESSAGES: Record<NameRejection, string> = {
  too_short: `Names need at least ${NAME_MIN_LENGTH} characters.`,
  too_long: `Names can have at most ${NAME_MAX_LENGTH} characters.`,
  invalid_characters:
    'Use lowercase letters, numbers and single hyphens, not at the start or end.',
  reserved: 'That name is reserved. Try another.',
  blocked: "That name isn't allowed. Try another.",
};
