import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { Currency, ModelInfo, UsageGroup, UsageReport, UsageScene, UsageStat } from '../../contracts/models.js'

function tokens(value?: number) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function identity(row: Record<string, SQLOutputValue>) {
  return {
    scene: row.scene as UsageScene, modelId: String(row.model_id), name: String(row.name),
    model: String(row.model), providerName: String(row.provider_name),
  }
}

export class UsageStore {
  constructor(private readonly db: DatabaseSync) {
    // Preserve the label and per-million rates at call time, even after the
    // model is renamed or removed. SQLite propagates missing inputs as NULL.
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_usage (
        id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, scene TEXT NOT NULL,
        model_id TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, provider_name TEXT NOT NULL,
        success INTEGER NOT NULL CHECK (success IN (0, 1)),
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        input_tokens INTEGER CHECK (input_tokens >= 0),
        output_tokens INTEGER CHECK (output_tokens >= 0),
        currency TEXT NOT NULL CHECK (currency IN ('CNY', 'USD')),
        input_price REAL CHECK (input_price >= 0),
        output_price REAL CHECK (output_price >= 0),
        cost REAL GENERATED ALWAYS AS (
          (input_tokens * input_price + output_tokens * output_price) / 1000000.0
        ) STORED
      ) STRICT;
      CREATE INDEX IF NOT EXISTS model_usage_by_scene ON model_usage(model_id, scene);
    `)
  }

  record(model: ModelInfo, scene: UsageScene, stat: UsageStat): void {
    this.db.prepare(`
      INSERT INTO model_usage (
        created_at, scene, model_id, name, model, provider_name, success, duration_ms,
        input_tokens, output_tokens, currency, input_price, output_price
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      new Date().toISOString(), scene, model.id, model.name, model.model, model.providerName,
      Number(stat.success), Math.max(0, Math.round(stat.durationMs)),
      tokens(stat.inputTokens), tokens(stat.outputTokens), model.currency,
      model.inputPrice ?? null, model.outputPrice ?? null,
    )
  }

  report(): UsageReport {
    const groups = this.db.prepare(`
      WITH totals AS (
        SELECT MAX(id) AS latest, COUNT(*) AS calls, SUM(success) AS successes,
          SUM(duration_ms) AS duration, SUM(input_tokens) AS inputs, SUM(output_tokens) AS outputs,
          COUNT(*) FILTER (WHERE input_tokens IS NULL OR output_tokens IS NULL) AS unknown_tokens,
          COUNT(*) - COUNT(cost) AS unknown_cost,
          SUM(cost) FILTER (WHERE currency = 'CNY') AS cny,
          SUM(cost) FILTER (WHERE currency = 'USD') AS usd
        FROM model_usage GROUP BY model_id, scene
      )
      SELECT scene, model_id, name, model, provider_name, totals.*
      FROM totals JOIN model_usage ON model_usage.id = totals.latest ORDER BY latest DESC
    `).all().map((row): UsageGroup => {
      const costs: UsageGroup['costs'] = {}
      if (row.cny !== null) costs.CNY = Number(row.cny)
      if (row.usd !== null) costs.USD = Number(row.usd)
      return {
        ...identity(row), calls: Number(row.calls), successes: Number(row.successes),
        durationMs: Number(row.duration), inputTokens: Number(row.inputs ?? 0), outputTokens: Number(row.outputs ?? 0),
        unknownTokens: Number(row.unknown_tokens), unknownCost: Number(row.unknown_cost), costs,
      }
    })
    const recent = this.db.prepare('SELECT * FROM model_usage ORDER BY id DESC LIMIT 50').all().map(row => ({
      ...identity(row), createdAt: String(row.created_at), durationMs: Number(row.duration_ms),
      success: Boolean(row.success), currency: row.currency as Currency,
      inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
      outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
      cost: row.cost === null ? null : Number(row.cost),
    }))
    return { groups, recent }
  }
}
