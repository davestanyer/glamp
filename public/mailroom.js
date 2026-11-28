// Presentation only; the Activity API keeps its original attribution.
export function activityActorLabel({ actor, actorRole }) {
  if (actorRole === 'owner') return 'You';
  if (!actor || (!actorRole && actor === 'Unknown actor')) return 'Default agent';
  return actor;
}

// Received timestamps are instants, rendered in the reader's local timezone.
// A deadline is a civil date, never converted from UTC midnight.
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const absoluteTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' });
const day = d => [d.getFullYear(), d.getMonth(), d.getDate()].join('/');
export function receivedLabel(instant, now = new Date()) {
  const stamp = new Date(instant);
  if (!Number.isFinite(stamp.valueOf())) return 'Unknown date';
  if (day(stamp) === day(now)) return 'Today';
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day(stamp) === day(yesterday)) return 'Yesterday';
  return (stamp.getFullYear() === now.getFullYear() ? shortDate : longDate).format(stamp);
}
// The local start of the due day is a new reason to pay attention, even when
// this task (or the whole inbox) was marked read before its deadline arrived.
// Null means ineligible, including for a saved manual unread override.
export function unreadVersion(card, now = new Date()) {
  if (!card || card.archived) return null;
  const updated = card.updatedAt || '';
  if (!card.isTask) return updated;
  const pad = n => String(n).padStart(2, '0');
  const today = `${String(now.getFullYear()).padStart(4, '0')}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
  if (card.status === 'done' || card.endingDate !== today) return null;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const start = midnight.toISOString();
  return updated > start ? updated : start;
}

export function isMailUnread(card, readState, now = new Date()) {
  const version = unreadVersion(card, now);
  if (version === null) return false;
  if (readState.forceUnread?.[card.id]) return true;
  const seen = readState.seenAt?.[card.id] || '';
  const floor = readState.allReadBefore || '';
  const watermark = seen > floor ? seen : floor;
  return !watermark || version > watermark;
}

export const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
function received(instant, node) {
  const time = node('time', '', receivedLabel(instant));
  const date = new Date(instant);
  if (Number.isFinite(date.valueOf())) {
    time.dateTime = instant;
    time.title = `Received ${absoluteTime.format(date)}`;
    time.setAttribute('aria-label', time.title);
  }
  return time;
}
function metadata(card, node) {
  const parts = node('span', 'mail-meta');
  parts.append(node('span', '', card.isTask ? 'Task' : 'Note'));
  if (card.endingDate) {
    const due = new Date(`${card.endingDate}T12:00:00`), now = new Date();
    const today = day(due) === day(now);
    const fmt = due.getFullYear() === now.getFullYear() ? shortDate : longDate;
    if (Number.isFinite(due.valueOf())) parts.append(node('span', today ? 'mail-due-today' : '', today ? 'Due today' : `Due ${fmt.format(due)}`));
  }
  if (card.status === 'done') parts.append(node('span', 'mail-done', 'Done'));
  if (card.status === 'review') parts.append(node('span', 'mail-review', 'Review'));
  return parts;
}
export function messageRow(card, { current, unread, showDot, node, href }) {
  const li = node('li'), a = node('a', `mail-message${unread ? ' unread' : ''}`);
  a.href = href;
  a.dataset.message = card.id;
  if (current) a.setAttribute('aria-current', 'true');
  const row = node('span', 'mail-sender-row'), from = node('span', 'mail-ident');
  if (unread && showDot) {
    from.append(node('span', 'unread-dot'), node('span', 'sr-only', 'Unread. '));
  }
  from.append(card.author || 'Unattributed');
  row.append(from, received(card.createdAt, node));
  a.append(row, node('span', 'mail-subject', card.title), metadata(card, node));
  li.append(a);
  return li;
}
export function letterContents(card, { node, renderBody, actions, gallery }) {
  const title = node('h2', '', card.title);
  title.id = 'letter-title';
  title.tabIndex = -1;
  const byline = node('div', 'mail-byline'), sender = node('span');
  sender.append(node('strong', '', card.author || 'Unattributed'), ' to you');
  byline.append(sender, received(card.createdAt, node));
  return [metadata(card, node), title, byline, renderBody(card.body), gallery, actions];
}
