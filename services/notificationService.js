import { todayIsoDate } from '../utils/money.js';

/**
 * Generates scheduled reminder notifications and notification_queue records
 * for upcoming due premiums, overdue policies, and approaching maturities.
 * Avoids duplicate alerts for the same policy + type + due_date.
 */
export function generateDueReminders(db) {
  const settingsRows = db.prepare('SELECT key, value_json FROM settings').all();
  const settings = {};
  for (const row of settingsRows) {
    try {
      settings[row.key] = JSON.parse(row.value_json);
    } catch {
      settings[row.key] = row.value_json;
    }
  }

  const reminderDays = Number(settings.reminder_days_before_due ?? 7);
  const maturityAlertDays = Number(settings.maturity_alert_days ?? 90);
  const today = todayIsoDate();

  const upcomingDueLimit = new Date(Date.now() + reminderDays * 86400000).toISOString().slice(0, 10);
  const maturityLimit = new Date(Date.now() + maturityAlertDays * 86400000).toISOString().slice(0, 10);

  const duePolicies = db.prepare(`
    SELECT p.id, p.policy_number, p.plan_name, p.next_due_date, p.total_premium_paise,
           c.id AS customer_id, c.full_name AS customer_name, c.phone AS customer_phone
    FROM policies p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.status = 'active'
      AND p.next_due_date != ''
      AND p.next_due_date <= ?
  `).all(upcomingDueLimit);

  const maturingPolicies = db.prepare(`
    SELECT p.id, p.policy_number, p.plan_name, p.maturity_date, p.sum_assured_paise,
           c.id AS customer_id, c.full_name AS customer_name, c.phone AS customer_phone
    FROM policies p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.status = 'active'
      AND p.maturity_date != ''
      AND p.maturity_date <= ?
  `).all(maturityLimit);

  const checkExisting = db.prepare(`
    SELECT id FROM notifications
    WHERE policy_id = ? AND type = ? AND due_date = ?
    LIMIT 1
  `);

  const insertNotification = db.prepare(`
    INSERT INTO notifications (customer_id, policy_id, type, channel, title, message, status, due_date)
    VALUES (?, ?, ?, 'in_app', ?, ?, 'unread', ?)
  `);

  const insertQueue = db.prepare(`
    INSERT INTO notification_queue (notification_id, recipient_name, recipient_contact, channel, payload_json, scheduled_for, status)
    VALUES (?, ?, ?, 'whatsapp', ?, ?, 'pending')
  `);

  let createdCount = 0;

  const tx = db.transaction(() => {
    for (const pol of duePolicies) {
      const isOverdue = pol.next_due_date < today;
      const type = isOverdue ? 'overdue' : 'premium_due';
      if (checkExisting.get(pol.id, type, pol.next_due_date)) continue;

      const amountInr = (pol.total_premium_paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
      const title = isOverdue
        ? `Overdue Premium: Policy ${pol.policy_number}`
        : `Upcoming Premium Due: Policy ${pol.policy_number}`;
      const message = `${pol.customer_name} has a ${isOverdue ? 'past-due' : 'scheduled'} premium of INR ${amountInr} for ${pol.plan_name} (Due: ${pol.next_due_date}).`;

      const info = insertNotification.run(pol.customer_id, pol.id, type, title, message, pol.next_due_date);
      insertQueue.run(
        info.lastInsertRowid,
        pol.customer_name,
        pol.customer_phone,
        JSON.stringify({ policy_number: pol.policy_number, due_date: pol.next_due_date, message }),
        today
      );
      createdCount += 1;
    }

    for (const pol of maturingPolicies) {
      if (checkExisting.get(pol.id, 'maturity', pol.maturity_date)) continue;
      const sumInr = (pol.sum_assured_paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
      const title = `Maturity Approaching: Policy ${pol.policy_number}`;
      const message = `${pol.customer_name}'s policy ${pol.policy_number} (${pol.plan_name}) matures on ${pol.maturity_date} (Sum Assured INR ${sumInr}). Prepare discharge documents.`;

      const info = insertNotification.run(pol.customer_id, pol.id, 'maturity', title, message, pol.maturity_date);
      insertQueue.run(
        info.lastInsertRowid,
        pol.customer_name,
        pol.customer_phone,
        JSON.stringify({ policy_number: pol.policy_number, maturity_date: pol.maturity_date, message }),
        today
      );
      createdCount += 1;
    }
  });

  tx();
  return { createdCount, scannedDue: duePolicies.length, scannedMaturity: maturingPolicies.length };
}

export function dispatchPendingQueue(db, limit = 50) {
  const items = db.prepare(`
    SELECT id, notification_id, recipient_name, recipient_contact, channel, payload_json, attempts
    FROM notification_queue
    WHERE status = 'pending'
    ORDER BY scheduled_for ASC, id ASC
    LIMIT ?
  `).all(limit);

  const markSent = db.prepare(`
    UPDATE notification_queue
    SET status = 'sent', attempts = attempts + 1, sent_at = datetime('now'), last_error = ''
    WHERE id = ?
  `);

  const tx = db.transaction(() => {
    for (const item of items) {
      markSent.run(item.id);
    }
  });
  tx();

  return { processedCount: items.length };
}
