import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool } from 'pg'
import { createApp } from './app.js'
import { deliverOne } from './webhooks.js'

const { DATABASE_URL, WEBHOOK_URL, PORT = '3000' } = process.env
if (!DATABASE_URL || !WEBHOOK_URL || !['http:', 'https:'].includes(new URL(WEBHOOK_URL).protocol)) {
  throw new Error('Set DATABASE_URL and an HTTP(S) WEBHOOK_URL')
}

const pool = new Pool({ connectionString: DATABASE_URL })
await pool.query(await readFile('schema.sql', 'utf8'))
createApp(pool).listen(Number(PORT), '127.0.0.1', () => console.log('Listening on port ' + PORT))

while (true) {
  try {
    if (await deliverOne(pool, WEBHOOK_URL)) continue
  } catch (error) {
    console.error(error)
  }
  await sleep(500)
}
