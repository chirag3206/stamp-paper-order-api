import assert from 'node:assert/strict'

const url = 'http://127.0.0.1:3000/orders'
const key = crypto.randomUUID()

async function send(path, body, requestKey) {
  const response = await fetch(url + path, {
    method: path ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey },
    body: JSON.stringify(body)
  })
  const order = await response.json()
  if (!response.ok) throw new Error(order.error)
  console.log(response.status, order.id, order.status)
  return order
}

const details = { state: 'Karnataka', documentType: 'Rent agreement', amount: 500 }
const order = await send('', details, key)
assert.deepEqual(await send('', details, key), order)
for (const status of ['stamped', 'shipped', 'delivered']) {
  await send('/' + order.id + '/status', { status }, crypto.randomUUID())
}
const result = await fetch(url + '/' + order.id)
assert.equal((await result.json()).status, 'delivered')
