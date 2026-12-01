/**
 * Whose policy a help article is (server/domain/support/helpCenter.js
 * sourceOf): Trackstar's, what we do for the customer, or Artelo's, what our
 * printer covers for us. Artelo's are the ones in the "Artelo policies" group.
 */
export type PolicySource = 'artelo' | 'trackstar'
export const ARTELO_GROUP = 'Artelo policies'
export const sourceOfGroup = (group?: string | null): PolicySource => ((group || '').trim().toLowerCase() === ARTELO_GROUP.toLowerCase() ? 'artelo' : 'trackstar')
