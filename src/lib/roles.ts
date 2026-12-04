/**
 * Roles, and what each one can see. What the non-admin roles include is set
 * by an admin in Settings > Admin > Roles and enforced on the server
 * (api/_lib/roles.js); the signed-in person's list arrives as `user.caps`.
 * DEFAULT_CAPS here is only the fallback for a session that has not loaded
 * it yet.
 */
export type Role = 'admin' | 'sales' | 'fulfillment' | 'support' | 'creators' | 'head_designer' | 'designer'

export type Capability =
  | 'sales' | 'support' | 'support.own' | 'creators' | 'hours' | 'orders.assign_custom' | 'orders.render' | 'orders.add_photo' | 'orders.message_customer'
  | 'bulk.invoice' | 'tools.discounts' | 'tools.pace' | 'tools.weather' | 'tools.surveys' | 'tools.samples'
  | 'settings.pricing' | 'settings.reviews' | 'settings.stats' | 'settings.design_needs' | 'settings.data' | 'settings.admin'

export type Caps = '*' | Capability[]

export const ROLES: Role[] = ['admin', 'sales', 'fulfillment', 'support', 'creators', 'head_designer', 'designer']

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Admin',
  sales: 'Sales & Marketing',
  fulfillment: 'Fulfillment',
  support: 'Customer Support',
  creators: 'Creators',
  head_designer: 'Head of Design',
  designer: 'Junior Designer',
}

export const CAPABILITY_LABEL: Partial<Record<Capability, string>> = {
  sales: 'Sales',
  support: 'Support',
  'support.own': 'Own conversations',
  creators: 'Creators',
  hours: 'Hours',
  'orders.assign_custom': 'Assign customs',
  'orders.render': 'Automated designs',
  'orders.add_photo': 'Add customer photos',
  'orders.message_customer': 'Email customers',
  'tools.discounts': 'Discounts',
  'tools.pace': 'Pace',
  'tools.weather': 'Weather',
  'tools.surveys': 'Design Survey',
  'bulk.invoice': 'Bulk invoices',
  'tools.samples': 'Samples',
  'settings.pricing': 'Pricing',
  'settings.reviews': 'Reviews',
  'settings.stats': 'Stats',
  'settings.design_needs': 'Design Needs',
}

const DEFAULT_CAPS: Record<Role, Caps> = {
  admin: '*',
  sales: ['sales', 'bulk.invoice', 'creators', 'tools.discounts', 'tools.pace', 'tools.weather', 'tools.surveys', 'settings.pricing', 'settings.reviews', 'settings.stats'],
  fulfillment: ['support', 'creators', 'orders.render', 'orders.add_photo', 'tools.discounts', 'tools.pace', 'tools.weather', 'settings.stats', 'settings.design_needs'],
  support: ['support', 'hours', 'tools.discounts', 'tools.pace', 'tools.weather'],
  creators: ['creators', 'hours', 'tools.discounts'],
  head_designer: ['support.own', 'orders.assign_custom', 'orders.message_customer', 'tools.pace', 'tools.weather', 'tools.surveys', 'settings.stats', 'settings.design_needs'],
  designer: ['support.own', 'orders.message_customer', 'tools.pace', 'tools.weather', 'tools.surveys', 'settings.stats', 'settings.design_needs'],
}

/** "staff" (from before roles) and anything unknown read as designer, the narrowest. */
export function normalizeRole(role?: string | null): Role {
  return (ROLES as string[]).includes(role || '') ? (role as Role) : 'designer'
}

/** Every role a person has: their main role plus any extras (Settings > People ticks several). */
export function rolesOf(u?: { role?: string | null; extraRoles?: string[] | null } | null): Role[] {
  if (!u) return []
  return [...new Set([u.role, ...(u.extraRoles || [])].filter(Boolean).map(r => normalizeRole(r)))]
}

export function capsCan(caps: Caps | undefined, capability: Capability) {
  return caps === '*' || Boolean(caps?.includes(capability))
}

export function roleCan(role: string | null | undefined, capability: Capability, caps?: Caps) {
  return capsCan(caps ?? DEFAULT_CAPS[normalizeRole(role)], capability)
}

/** "Fulfillment, plus Sales, Creators, Pace and Stats": what a role includes, in a line. */
export function describeCaps(caps: Caps | undefined): string {
  if (caps === '*') return 'Everything, including people, data and maintenance'
  const names = (caps || []).map(c => CAPABILITY_LABEL[c]).filter(Boolean) as string[]
  if (!names.length) return 'Fulfillment only'
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]
  return `Fulfillment, plus ${list}`
}
