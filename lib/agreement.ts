import type { AppUser } from '@/lib/types';

export const AGREEMENT_VERSION = '1.0';

export function hasAcceptedAgreement(user: Pick<AppUser, 'agreement_version' | 'agreement_accepted_at'>) {
  return user.agreement_version === AGREEMENT_VERSION && Boolean(user.agreement_accepted_at);
}

export function getPostLoginRoute(user: AppUser): '/first-login' | '/agreement' | '/(tabs)' {
  if (user.must_reset_password) return '/first-login';
  return hasAcceptedAgreement(user) ? '/(tabs)' : '/agreement';
}
