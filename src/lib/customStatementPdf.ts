/**
 * A designer's customs for a month as a PDF, to send to them: every custom
 * with its date, order, runner, race, whether it was new or a repeat, and
 * its rate, then the count and the total. The same rows the report shows
 * (server/domain/orders/customCounter.js); nothing is recomputed here.
 * The PDF library loads only when a download is asked for.
 */
type Row = { display: string; item: number; runnerName: string; race: string; customerName: string | null; completedAt: string; estimated: boolean; repeat: boolean; rateCents: number }
type Designer = { name: string; count: number; repeats: number; rateCents: number; repeatRateCents: number; payoutCents: number; orders: Row[] }

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })

export async function downloadCustomStatement(designer: Designer, monthLabel: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const left = 48
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(26, 26, 26)
  doc.text('Custom designs', left, 64)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(102, 102, 102)
  doc.text(`${designer.name} · ${monthLabel} · Trackstar`, left, 82)

  const fresh = designer.count - designer.repeats
  autoTable(doc, {
    startY: 104, margin: { left, right: left },
    head: [['Date', 'Order', 'Runner', 'Race', 'Type', 'Rate']],
    body: designer.orders.map(o => [
      `${day(o.completedAt)}${o.estimated ? '*' : ''}`, `${o.display}${o.item > 1 ? ` (item ${o.item})` : ''}`,
      o.runnerName || o.customerName || '', o.race, o.repeat ? 'Repeat' : 'New', usd(o.rateCents),
    ]),
    foot: [['', '', '', '', `${designer.count} design${designer.count === 1 ? '' : 's'}`, usd(designer.payoutCents)]],
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 5, textColor: [26, 26, 26], lineColor: [224, 224, 224], lineWidth: 0.5 },
    headStyles: { fillColor: [246, 245, 242], textColor: [102, 102, 102], fontStyle: 'bold' },
    footStyles: { fillColor: [246, 245, 242], textColor: [26, 26, 26], fontStyle: 'bold' },
    columnStyles: { 5: { halign: 'right' } },
    showFoot: 'lastPage', theme: 'grid',
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- autotable records where it stopped on the document
  let y = ((doc as any).lastAutoTable?.finalY || 104) + 24
  if (y > 720) { doc.addPage(); y = 64 }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(26, 26, 26)
  doc.text(`${fresh} new at ${usd(designer.rateCents)}${designer.repeats ? ` and ${designer.repeats} repeat${designer.repeats === 1 ? '' : 's'} at ${usd(designer.repeatRateCents)}` : ''}: ${usd(designer.payoutCents)} total.`, left, y)
  if (designer.orders.some(o => o.estimated)) { doc.setFontSize(8); doc.setTextColor(102, 102, 102); doc.text('* No proof on file, so it is dated by when it was sent to production.', left, y + 16) }
  doc.save(`Trackstar customs - ${designer.name} - ${monthLabel}.pdf`)
}
