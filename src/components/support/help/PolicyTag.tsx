import type { PolicySource } from './policySource'

/** "Artelo policy" or "Trackstar policy" on a help article (policySource.ts). */
export default function PolicyTag({ source, className = '' }: { source: PolicySource; className?: string }) {
  return source === 'artelo'
    ? <span className={`inline-flex items-center shrink-0 rounded-full bg-[#4600D6]/[0.08] px-2 py-0.5 text-[11px] font-medium text-[#4600D6] ${className}`}>Artelo policy</span>
    : <span className={`inline-flex items-center shrink-0 rounded-full bg-off-black/[0.06] px-2 py-0.5 text-[11px] font-medium text-off-black/60 ${className}`}>Trackstar policy</span>
}
