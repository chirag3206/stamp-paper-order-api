import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { before, after, beforeEach, test } from 'node:test'
import { Pool } from 'pg'
import { createApp } from '../src/app.js'
import { deliverOne } from '../src/webhooks.js'

const connectionString = process.env.TEST_DATABASE_URL
if (!connectionString) throw new Error('Set TEST_DATABASE_URL before testing')
const schema = 'test_' + crypto.randomUUID().replaceAll('-', '')
const admin = new Pool({ connectionString })
const pool = new Pool({ connectionString, options: '-c search_path=' + schema })
const server = createServer(createApp(pool))
const sample = { state: 'Karnataka', documentType: 'Rent agreement', amount: 500 }
let base: string

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  return 'http://127.0.0.1:' + address.port
}

before(async () => {
  await admin.query('CREATE SCHEMA ' + schema)
  await pool.query(await readFile('schema.sql', 'utf8'))
  base = await listen(server)
})

beforeEach(async () => {
  await pool.query('TRUNCATE orders, requests, webhooks')
})

after(async () => {
  server.close()
  await pool.end()
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
  await admin.end()
})

async function send(key: string, body: object = sample, id?: string) {
  const response = await fetch(base + '/orders' + (id ? '/' + id + '/status' : ''), {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
    body: JSON.stringify(body)
  })
  return { code: response.status, body: await response.json() }
}

test('concurrent retries create a single order and event', async () => {
  const results = await Promise.all(Array.from({length: 8}, () => send('same')))
  assert.equal(results[0].code, 201)
  for (const result of results) assert.deepEqual(result, results[0])
  assert.equal((await pool.query('SELECT * FROM orders')).rowCount, 1)
  assert.equal((await pool.query('SELECT * FROM webhooks')).rowCount, 1)
  assert.equal((await send('same', {...sample, amount: 100})).code, 409)
})

test('replaying a previous response never rolls the order back', async () => {
  const created = await send('create')
  const id = created.body.id
  assert.deepEqual(created.body, { ...sample, id, status: 'created' })
  for (const status of ['stamped', 'shipped', 'delivered']) {
    const result = await send(status, {status}, id)
    assert.equal(result.code, 200)
    assert.equal(result.body.status, status)
  }
  assert.deepEqual(await send('create'), created)
  assert.equal((await send('stamped', {status:'stamped'}, id)).body.status, 'stamped')
  const current = await fetch(base + '/orders/' + id)
  assert.equal((await current.json()).status, 'delivered')
  assert.equal((await pool.query('SELECT * FROM webhooks')).rowCount, 4)
})

test('no skipping, reversing or duplicating status changes', async () => {
  const { id } = (await send('create')).body
  assert.equal((await send('skip', {status:'shipped'}, id)).code, 409)
  const changes = await Promise.all(['a','b'].map(key => send(key, {status:'stamped'}, id)))
  assert.equal(changes[0].code, 200)
  assert.deepEqual(changes[0], changes[1])
  assert.equal((await send('a', {status:'shipped'}, id)).code, 409)
  assert.equal((await send('undo', {status:'created'}, id)).code, 409)
  assert.equal((await pool.query('SELECT * FROM webhooks')).rowCount, 2)
})

test('rejects bad input and unknown orders', async () => {
  for (const amount of [0, -1, 1.5, '500', null]) {
    assert.equal((await send('bad', {...sample, amount})).code, 400)
  }
  assert.equal((await send('bad', {...sample, state: ' '})).code, 400)
  assert.equal((await send('bad', {state:'Delhi', amount:100})).code, 400)
  assert.equal((await send('')).code, 400)
  assert.equal((await send('bad', {status:'lost'}, crypto.randomUUID())).code, 400)
  assert.equal((await send('bad', {status:'stamped'}, crypto.randomUUID())).code, 404)
})

test('a 503 retries the same event and a 204 removes it', async t => {
  const events: { id: string, orderId: string, previousStatus: string | null, status: string }[] = []
  const receiver = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    events.push(JSON.parse(body))
    res.writeHead(events.length === 1 ? 503 : 204).end()
  })
  const url = await listen(receiver)
  t.after(() => { receiver.close() })
  const { id } = (await send('create')).body
  await deliverOne(pool, url)
  assert.equal((await pool.query('SELECT attempts FROM webhooks')).rows[0].attempts, 1)
  await pool.query('UPDATE webhooks SET next_attempt = now()')
  await deliverOne(pool, url)
  assert.deepEqual(events[0], events[1])
  assert.equal(events[0].orderId, id)
  assert.equal(events[0].previousStatus, null)
  await send('stamp', {status:'stamped'}, id)
  await deliverOne(pool, url)
  assert.equal(events[2].previousStatus, 'created')
  assert.equal(events[2].status, 'stamped')
  assert.notEqual(events[0].id, events[2].id)
  assert.equal(await deliverOne(pool, url), false)
})
