import { PAGES, type Role } from './auth/roles';
export interface NavItem { href: string; label: string }
export const navFor = (role: Role): NavItem[] => PAGES.filter((p) => p.nav !== false && p.roles.includes(role)).map(({ href, label }) => ({ href, label }));
