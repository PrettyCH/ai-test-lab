import { getStatus, runExperiment } from '../../packages/lab/index.js'
import { createLabServer } from './app.js'

const port = Number(process.env.PORT ?? 4317)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 应在 1 至 65535 之间')
const { server, shutdown } = createLabServer({ getStatus, runExperiment })
server.once('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? '端口已占用，请检查已启动的工作台或设置 PORT' : '本地工作台无法启动')
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => {
  console.log('AI Test Lab  http://127.0.0.1:' + port)
})

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
