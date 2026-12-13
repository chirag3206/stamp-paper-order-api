import { createServer } from 'node:http'

createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  console.log(body)
  res.writeHead(204).end()
}).listen(4000, '127.0.0.1', () => console.log('Watching for webhooks on port 4000'))
