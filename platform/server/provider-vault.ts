import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { RequestError } from './http.js'

// The file and database are separate. Backups of the full directory are still sensitive.
export class ProviderVault {
  private readonly file: string

  constructor(private readonly db: DatabaseSync, root: string) {
    this.file = join(root, 'model.key')
  }

  private key(create: boolean) {
    const expected = this.db.prepare('SELECT key_hash FROM model_settings WHERE id = 1').get()!.key_hash
    if (!expected && create && !this.db.prepare('SELECT 1 FROM providers WHERE encrypted_key IS NOT NULL').get()) {
      try {
        writeFileSync(this.file, randomBytes(32), { mode: 0o600, flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new RequestError(500, '无法创建本机密钥文件')
      }
    }
    try {
      const fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
          throw new Error()
        }
        const key = readFileSync(fd)
        const digest = createHash('sha256').update(key).digest('hex')
        if (expected && digest !== expected) throw new Error()
        if (!expected) this.db.prepare('UPDATE model_settings SET key_hash = ? WHERE id = 1').run(digest)
        return key
      } finally {
        closeSync(fd)
      }
    } catch {
      throw new RequestError(500, '本机密钥文件缺失、已更换或权限不正确，请恢复原 model.key 并检查权限')
    }
  }

  // Bind credentials to their provider ID and exact destination. Layout is
  // nonce (12 bytes), authentication tag (16 bytes), then the ciphertext.
  encrypt(id: string, endpoint: string, apiKey: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key(true), nonce)
    cipher.setAAD(Buffer.from(JSON.stringify([id, endpoint])))
    const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
  }

  decrypt(id: string, endpoint: string, data: Uint8Array) {
    const key = this.key(false)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      decipher.setAAD(Buffer.from(JSON.stringify([id, endpoint])))
      decipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      throw new RequestError(500, '模型密钥无法解密，请检查本机密钥和模型配置')
    }
  }

  // Only an explicit deletion/clear of the last encrypted credential releases
  // the pin. This lets the owner recover after losing the entire key file.
  forgetUnusedKey() {
    this.db.exec(`
      UPDATE model_settings SET key_hash = NULL WHERE id = 1
      AND NOT EXISTS (SELECT 1 FROM providers WHERE encrypted_key IS NOT NULL)
    `)
  }
}
