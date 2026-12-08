const { neon } = require('@neondatabase/serverless');

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error('伺服器尚未設定 DATABASE_URL 環境變數');
  }
  return neon(process.env.DATABASE_URL);
}

let isInitialized = false;

/**
 * 自動建立資料表，並在資料庫全空時建立第一份 12 班預設場次
 */
async function ensureDbInitialized() {
  const sql = getSql();
  if (isInitialized) return sql;

  await sql`
    CREATE TABLE IF NOT EXISTS inspection_sessions (
      id SERIAL PRIMARY KEY,
      session_name VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS classroom_records (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES inspection_sessions(id) ON DELETE CASCADE,
      form_name VARCHAR(20) NOT NULL,
      class_name VARCHAR(10) NOT NULL,
      last_used_date VARCHAR(20) DEFAULT '',
      garbage VARCHAR(10) DEFAULT 'Good',
      markers VARCHAR(10) DEFAULT 'Good',
      row_spacing VARCHAR(10) DEFAULT 'Good',
      whiteboard VARCHAR(10) DEFAULT 'Good',
      teacher_desk VARCHAR(10) DEFAULT 'Good',
      ai_comment TEXT DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (session_id, class_name)
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS ai_calibration_logs (
      id SERIAL PRIMARY KEY,
      session_name VARCHAR(100),
      class_name VARCHAR(10),
      source_type VARCHAR(50),
      ai_ratings JSONB,
      teacher_ratings JSONB NOT NULL,
      diff_summary TEXT,
      teacher_comment TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  const existing = await sql`SELECT id FROM inspection_sessions LIMIT 1`;
  if (existing.length === 0) {
    const inserted = await sql`
      INSERT INTO inspection_sessions (session_name)
      VALUES ('課室日誌紀錄_預設場次')
      RETURNING id
    `;
    const sessionId = inserted[0].id;
    await seedDefaultClasses(sql, sessionId);
  }

  isInitialized = true;
  return sql;
}

/**
 * 為指定場次建立中一至中三（1A~3D 共 12 班）初始紀錄
 */
async function seedDefaultClasses(sql, sessionId) {
  const forms = [
    { form: '中一', classes: ['1A', '1B', '1C', '1D'] },
    { form: '中二', classes: ['2A', '2B', '2C', '2D'] },
    { form: '中三', classes: ['3A', '3B', '3C', '3D'] }
  ];

  for (const group of forms) {
    for (const cls of group.classes) {
      await sql`
        INSERT INTO classroom_records (session_id, form_name, class_name)
        VALUES (${sessionId}, ${group.form}, ${cls})
        ON CONFLICT (session_id, class_name) DO NOTHING
      `;
    }
  }
}

/**
 * 驗證後台管理 PIN 碼（若 Vercel 環境變數未設定 ADMIN_PIN，則預設不鎖定）
 */
function verifyAdminPin(req) {
  const requiredPin = (process.env.ADMIN_PIN || '').trim();
  if (!requiredPin) return true;
  const providedPin = String(req.headers['x-admin-pin'] || '').trim();
  return providedPin === requiredPin;
}

module.exports = {
  getSql,
  ensureDbInitialized,
  seedDefaultClasses,
  verifyAdminPin
};
