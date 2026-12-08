import { getDb } from '../../../db'

const initialized = new WeakSet<object>()

function deviceDb() {
  const db = getDb()
  if (!db) throw new Error('MCU device registry requires SQLite')
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS studio_mcu_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES studio_accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      device_code TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (user_id, device_code)
    )`)
    initialized.add(db)
  }
  return db
}

export function listMcuDevices(userId: number) {
  const rows = deviceDb().prepare(`
    SELECT id, name, device_code, created_at FROM studio_mcu_devices
    WHERE user_id = ? ORDER BY id DESC
  `).all(userId)
  return rows.map(({ id, name, device_code, created_at }) => ({ id, name, device_code, created_at, is_official: false }))
}

export function registerMcuDevice(userId: number, name: string, code: string) {
  deviceDb().prepare(`
    INSERT INTO studio_mcu_devices (user_id, name, device_code, created_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (user_id, device_code) DO NOTHING
  `).run(userId, name, code, Date.now())
}

export function renameMcuDevice(userId: number, id: number, name: string) {
  return deviceDb().prepare('UPDATE studio_mcu_devices SET name = ? WHERE user_id = ? AND id = ?')
    .run(name, userId, id).changes > 0
}

export function mcuDeviceCode(userId: number, id: number): string | undefined {
  const row = deviceDb().prepare('SELECT device_code FROM studio_mcu_devices WHERE user_id = ? AND id = ?')
    .get(userId, id)
  return row?.device_code as string | undefined
}

export function removeMcuDevice(userId: number, id: number) {
  deviceDb().prepare('DELETE FROM studio_mcu_devices WHERE user_id = ? AND id = ?').run(userId, id)
}
