type Row = Record<string, any>;
export type Mail = { subject: string; text: string; html: string; attachments?: { filename: string; content: string; contentType: string }[] };
export const money = (c: number) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]!);
const mail = (subject: string, lines: string[], extra: Partial<Mail> = {}): Mail => ({
  subject, text: lines.join('\n\n'),
  html: `<div style="font:16px/1.5 Arial,sans-serif;color:#14213d;max-width:560px">${lines.map((l) => `<p>${esc(l).replace(/(https?:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>`).join('')}</div>`, ...extra,
});

export const won = (o: Row, app: string) => mail(`You won: ${o.title}`, [
  `Hi ${o.buyer.name},`, `Your bid of ${money(o.amount_cents)} won "${o.title}". We are charging your saved card now and will send an invoice when it goes through.`, `See your purchases: ${app}/account`]);
export const paymentFailed = (o: Row) => mail(`Payment failed for ${o.title}`, [
  `Hi ${o.buyer.name},`, `We could not charge ${money(o.amount_cents)} for "${o.title}". Reason: ${o.failure_reason}`, 'The item has been offered to the next-highest bidder. Update your saved card before you bid again.']);
export const offer = (o: Row, app: string) => mail(`You can still get ${o.title}`, [
  `Hi ${o.buyer.name},`, `The winning bidder's payment did not go through. You were next, so "${o.title}" is yours for ${money(o.amount_cents)} if you want it.`,
  `Accept or decline by ${new Date(o.offer_expires_at).toUTCString()}: ${app}/account`, 'Your card is charged only if you accept.']);
export const invoice = (o: Row) => {
  const no = `INV-${o.id.slice(0, 8).toUpperCase()}`, date = new Date(o.paid_at).toISOString().slice(0, 10);
  return mail(`Invoice ${no} for ${o.title}`, [`Hi ${o.buyer.name},`, `Thank you. We received ${money(o.amount_cents)} for "${o.title}".`, `Invoice number: ${no}`, `Date: ${date}`, `Payment reference: ${o.payment_ref}`, 'The invoice is attached.'], {
    attachments: [{ filename: `${no}.html`, contentType: 'text/html', content:
      `<!doctype html><meta charset="utf-8"><title>${no}</title><body style="font:16px/1.5 Arial;max-width:640px;margin:48px auto;color:#14213d"><h1>Invoice ${no}</h1><p>Date: ${date}<br>Billed to: ${esc(o.buyer.name)}, ${esc(o.buyer.email)}<br>Sold by: ${esc(o.seller.name)}</p><table style="width:100%;border-collapse:collapse"><tr><td style="padding:12px 0;border-top:2px solid">${esc(o.title)}</td><td style="text-align:right;border-top:2px solid">${money(o.amount_cents)}</td></tr><tr><td style="padding:12px 0;border-top:1px solid"><b>Paid</b></td><td style="text-align:right;border-top:1px solid"><b>${money(o.amount_cents)}</b></td></tr></table><p>Payment reference: ${esc(o.payment_ref)}</p>` }] });
};
export const payout = (o: Row, fee: number) => {
  const cut = Math.round(o.amount_cents * fee);
  return mail(`Payout summary for ${o.title}`, [`Hi ${o.seller.name},`, `"${o.title}" sold and the buyer has paid.`, `Sale price: ${money(o.amount_cents)}`, `House fee (${Math.round(fee * 100)}%): ${money(cut)}`, `Your payout: ${money(o.amount_cents - cut)}`]);
};
export const relist = (a: Row, start: number, reserve: number | null, reason: string, app: string) => mail(`${a.title} did not sell. Try these prices`, [
  `Hi ${a.seller.name},`, reason, `Suggested starting price: ${money(start)}`, reserve === null ? 'Suggested reserve: none' : `Suggested reserve: ${money(reserve)}`, `Relist it from your listings: ${app}/sell`]);
