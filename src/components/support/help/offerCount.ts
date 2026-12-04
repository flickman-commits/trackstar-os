import type { Offers } from '@/lib/helpApi'

/** Offers a customer can use today, for the Offers tab's count. */
export const liveCount = (o: Offers) => o.automatic.length + o.codes.length + o.site.filter(s => s.state === 'live').length
