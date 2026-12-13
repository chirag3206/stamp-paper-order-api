import type { Pool } from 'pg'
import { transaction } from './db.js'

export async function deliverOne(pool: Pool, url: string) {
  return transaction(pool, async db => {
    const { rows: [event] } = await db.query(`
      SELECT id, order_id AS "orderId", previous_status AS "previousStatus",
             status, occurred_at AS "occurredAt"
      FROM webhooks WHERE next_attempt <= now()
      ORDER BY occurred_at LIMIT 1 FOR UPDATE SKIP LOCKED`)
    if (!event) return false

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(3000),
        redirect: 'error'
      })
      await response.body?.cancel()
      if (!response.ok) throw new Error('HTTP ' + response.status)
    } catch (error) {
      console.warn('Retrying webhook', event.id, String(error))
      await db.query(`
        UPDATE webhooks SET attempts = attempts + 1,
          next_attempt = clock_timestamp() + interval '1 second' * power(2, least(attempts, 8))
        WHERE id = $1`, [event.id])
      return true
    }
    await db.query('DELETE FROM webhooks WHERE id = $1', [event.id])
    return true
  })
}
