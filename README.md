# Stamp paper orders

A small TypeScript API backed by PostgreSQL. An order moves one step at a time through `created → stamped → shipped → delivered`.

## Run locally

Use Node 22 and a fresh PostgreSQL database. The API creates its tables on startup. Run `npm ci` and `npm run build` from the project folder.

1. Start the sample webhook receiver with `node receiver.mjs`.
2. In another PowerShell window, set the connection string for your database and start the API.

```powershell
$env:DATABASE_URL = "postgres://user:password@localhost:5432/stamp_orders"
$env:WEBHOOK_URL = "http://127.0.0.1:4000"
npm start
```

3. In a third window, run `node demo.mjs`. The first two lines should have the same order ID because the demo sends the same creation request twice. The receiver should print four events.

For tests, set `$env:TEST_DATABASE_URL = $env:DATABASE_URL` in the window with the connection string and run `npm test`. The suite creates and drops its own schema. One test deliberately returns HTTP 503 to trigger a retry.

## Requests

Send JSON and a unique `Idempotency-Key` header on every write. Reuse that key when retrying the same operation.

| Method and path | Body | Success |
| --- | --- | --- |
| POST /orders | `{"state":"Karnataka","documentType":"Rent agreement","amount":500}` | 201 |
| GET /orders/:id | None | 200 |
| PATCH /orders/:id/status | `{"status":"stamped"}` | 200 |

All three return the order with its ID and status. Amount is in whole rupees. State and document type are free text. Invalid input returns 400, an unknown order returns 404, and a skipped or backward step returns 409. Setting the current status again is harmless.

## What happens on retries?

A transaction locks the request key and saves the response with the order change. A retry returns that snapshot even if the order has since shipped. Use GET for the latest status. Changing the payload or target under the same key returns 409. A row lock also protects updates made with different keys.

The same transaction queues a webhook. A worker posts the event to `WEBHOOK_URL` and removes it after a 2xx response. Creation counts as the first change, with `previousStatus` set to null. Failed deliveries back off from 1 second to 256 seconds. Events may arrive out of order or more than once, so receivers should deduplicate by event `id` and use `orderId` to look up current state.

This demo assumes a single client. Before exposing it publicly, add authentication, scope keys per client, sign webhooks and set a retention period for saved responses.

## AI use

I used Codex to turn the brief into the API, SQL schema, tests and demo. Codex ran the tests against a temporary PostgreSQL instance, including eight simultaneous creates with one key and a failed webhook followed by a successful retry.
