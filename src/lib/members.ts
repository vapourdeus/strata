import type { Member, MemberId } from '../types/strata';

/** Placeholder team: there are no real accounts yet. */
export const MEMBERS: Record<MemberId, Member> = {
  anan: { id: 'anan', name: 'Anan', handle: '@anan', role: 'Systems', initials: 'AN' },
  jaime: { id: 'jaime', name: 'Jaime', handle: '@jaime', role: 'Product', initials: 'JM' },
  nuha: { id: 'nuha', name: 'Nuha', handle: '@nuha', role: 'Engineering', initials: 'NH' },
};
