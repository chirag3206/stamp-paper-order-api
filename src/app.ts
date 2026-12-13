import express, { type ErrorRequestHandler } from 'express'
import type { Pool, PoolClient } from 'pg'
import { transaction } from './db.js'

const statuses = ['created', 'stamped', 'shipped', 'delivered'] as const
type Status = typeof statuses[number]
type Order = {
  id: string
  state: string
  documentType: string
  amount: number
  status: Status
}
type Change = { order: Order, previous: Status | null }
const fields = 'id, state, document_type AS "documentType", amount, status'

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

function required(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 100 || value.includes('\0')) {
    throw new ApiError(400, field + ' must be 1 to 100 characters')
  }
  return value.trim()
}

function orderId(id: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    throw new ApiError(400, 'Invalid order id')
  }
  return id.toLowerCase()
}

async function write(pool: Pool, header: string | undefined, payload: object,
                     change: (db: PoolClient) => Promise<Change>): Promise<Order> {
  const key = required(header, 'Idempotency-Key')
  return transaction(pool, async db => {
    // Wait for any in-flight request with this key before checking its result.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const { rows: [saved] } = await db.query(
      'SELECT response, payload = $2::jsonb AS matches FROM requests WHERE key = $1',
      [key, payload])
    if (saved) {
      if (!saved.matches) throw new ApiError(409, 'Idempotency key already used for another request')
      return saved.response
    }

    const { order, previous } = await change(db)
    if (order.status !== previous) {
      await db.query('INSERT INTO webhooks(order_id, previous_status, status) VALUES ($1,$2,$3)',
        [order.id, previous, order.status])
    }
    await db.query('INSERT INTO requests(key, payload, response) VALUES ($1,$2,$3)', [key, payload, order])
    return order
  })
}

export function createApp(pool: Pool) {
  const app = express()
  app.use(express.json({ limit: '8kb' }))

  app.post('/orders', async (req, res) => {
    const state = required(req.body?.state, 'state')
    const documentType = required(req.body?.documentType, 'documentType')
    const amount = req.body?.amount
    if (!Number.isInteger(amount) || amount < 1 || amount > 2147483647) {
      throw new ApiError(400, 'Amount must be a positive integer up to 2147483647')
    }
    const order = await write(pool, req.get('Idempotency-Key'), {state, documentType, amount}, async db => {
      const result = await db.query<Order>(
        'INSERT INTO orders(state, document_type, amount) VALUES ($1,$2,$3) RETURNING ' + fields,
        [state, documentType, amount])
      return { order: result.rows[0], previous: null }
    })
    res.status(201).json(order)
  })

  app.get('/orders/:id', async (req, res) => {
    const result = await pool.query('SELECT ' + fields + ' FROM orders WHERE id = $1', [orderId(req.params.id)])
    if (!result.rowCount) throw new ApiError(404, 'Order not found')
    res.json(result.rows[0])
  })

  app.patch('/orders/:id/status', async (req, res) => {
    const id = orderId(req.params.id)
    const status = req.body?.status
    if (!statuses.includes(status)) throw new ApiError(400, 'Unknown status')
    const order = await write(pool, req.get('Idempotency-Key'), {id, status}, async db => {
      const result = await db.query<Order>('SELECT ' + fields + ' FROM orders WHERE id = $1 FOR UPDATE', [id])
      const current = result.rows[0]
      if (!current) throw new ApiError(404, 'Order not found')
      const previous = current.status
      if (previous === status) return { order: current, previous }
      if (statuses[statuses.indexOf(previous) + 1] !== status) {
        throw new ApiError(409, 'Cannot move from ' + previous + ' to ' + status)
      }
      await db.query('UPDATE orders SET status = $1 WHERE id = $2', [status, id])
      return { order: { ...current, status }, previous }
    })
    res.json(order)
  })

  const handleError: ErrorRequestHandler = (err, req, res, next) => {
    if (err instanceof ApiError) res.status(err.status).json({ error: err.message })
    else if (err.status === 400 || err.status === 413) res.status(err.status).json({ error: 'Invalid JSON or body too large' })
    else {
      console.error(err)
      res.status(500).json({ error: 'Internal server error' })
    }
  }
  app.use(handleError)
  return app
}
