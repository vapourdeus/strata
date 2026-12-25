/* Out-of-app inbox digests over SMTP. Strict copy: no em dashes, no exclamation marks. */
import type { InboxItem } from '../../src/types/strata';
import type { AppContext } from '../context';
import { prefsFor } from '../inbox';

export interface DigestEmail {
  subject: string;
  text: string;
  html: string;
}

const KIND_LABELS: Record<InboxItem['kind'], string> = {
  question: 'Question',
  held: 'Held run',
  review: 'Review',
  note: 'Note',
  mention: 'Mention',
};

const escHtml = (s: string) =>
  s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

const cleanCopy = (s: string) => s.replace(/\u2014/g, ', ').replace(/!/g, '.');

/** Pure email builder for unread inbox items. */
export function buildDigestEmail(memberName: string, items: InboxItem[]): DigestEmail {
  const safeName = cleanCopy(memberName.trim() || 'there');
  const count = items.length;
  const noun = count === 1 ? 'item' : 'items';
  const subject = `Strata inbox digest: ${count} unread ${noun}`;

  const textLines: string[] = [
    `Hi ${safeName},`,
    '',
    count === 0
      ? 'You have no unread inbox items in Strata.'
      : `You have ${count} unread ${noun} waiting in Strata:`,
    '',
  ];

  const htmlRows: string[] = [];
  for (const item of items) {
    const label = KIND_LABELS[item.kind] ?? 'Item';
    const title = cleanCopy(item.title);
    const snippet = item.body ? cleanCopy(item.body.trim().slice(0, 220)) : '';
    textLines.push(`- [${label}] ${title}`);
    if (snippet) textLines.push(`  ${snippet}`);
    htmlRows.push(
      `<li style="margin-bottom:10px"><strong>[${escHtml(label)}]</strong> ${escHtml(title)}${
        snippet ? `<div style="color:#666;margin-top:2px">${escHtml(snippet)}</div>` : ''
      }</li>`
    );
  }

  textLines.push('', 'Open Strata to reply or mark items as read.');

  const html = [
    `<p>Hi ${escHtml(safeName)},</p>`,
    count === 0
      ? '<p>You have no unread inbox items in Strata.</p>'
      : `<p>You have ${count} unread ${noun} waiting in Strata:</p><ul style="padding-left:18px">${htmlRows.join('')}</ul>`,
    '<p style="color:#777">Open Strata to reply or mark items as read.</p>',
  ].join('');

  return { subject, text: textLines.join('\n'), html };
}

export interface DigestTickResult {
  sent: number;
  skipped: boolean;
  recipients: string[];
}

/**
 * Send unread inbox digest emails for users who enabled immediate or daily digests.
 * Skips silently when SMTP is not configured.
 */
export async function runDigestTick(ctx: AppContext, now = Date.now()): Promise<DigestTickResult> {
  const mailView = await ctx.mail.view().catch(() => null);
  if (!mailView?.configured) {
    return { sent: 0, skipped: true, recipients: [] };
  }

  const allUsers = await ctx.access.listUsers();
  if (!allUsers.length) return { sent: 0, skipped: false, recipients: [] };

  const allInbox = await ctx.store.all('inbox');
  const recipients: string[] = [];

  for (const user of allUsers) {
    if (!user.email) continue;
    const prefs = await prefsFor(ctx, user.memberId);
    const mode = prefs.emailDigest ?? 'off';
    if (mode === 'off') continue;

    const lastDigestAt = (await ctx.store.getSetting<number>(`inboxDigestLast:${user.memberId}`)) ?? 0;

    if (mode === 'daily') {
      const d = new Date(now);
      const hour = typeof prefs.digestHourUtc === 'number' ? Math.max(0, Math.min(23, Math.floor(prefs.digestHourUtc))) : 9;
      const todaySlot = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, 0, 0, 0);
      if (now < todaySlot || lastDigestAt >= todaySlot) continue;
    }

    const unread = allInbox
      .filter((item) => item.recipientId === user.memberId && !item.readAt && !item.doneAt && item.createdAt > lastDigestAt)
      .sort((a, b) => a.createdAt - b.createdAt);

    if (!unread.length) continue;

    const email = buildDigestEmail(user.name, unread);
    try {
      await ctx.mail.send({ to: user.email, ...email });
      await ctx.store.setSetting(`inboxDigestLast:${user.memberId}`, now);
      recipients.push(user.email);
    } catch (e) {
      console.error(`[strata] digest send failed for ${user.email}:`, e);
    }
  }

  return { sent: recipients.length, skipped: false, recipients };
}
