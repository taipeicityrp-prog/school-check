const {
  ensureDbInitialized,
  seedDefaultClasses,
  verifyAdminPin
} = require('./_db');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureDbInitialized();

    // GET：取得所有巡查場次列表（最新建立的排在最前）
    if (req.method === 'GET') {
      const rows = await sql`
        SELECT id, session_name, created_at
        FROM inspection_sessions
        ORDER BY id DESC
      `;
      return res.status(200).json({
        sessions: rows.map(r => r.session_name),
        pinRequired: Boolean((process.env.ADMIN_PIN || '').trim())
      });
    }

    // POST：驗證 PIN 碼 或 建立新巡查場次
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

      if (!verifyAdminPin(req)) {
        return res.status(401).json({ error: '管理員 PIN 碼不正確，請重新輸入' });
      }

      // 僅驗證管理員密碼
      if (body.action === 'verify_pin') {
        return res.status(200).json({ valid: true });
      }

      const cleanName = String(body.sessionName || '').trim();
      if (!cleanName) {
        return res.status(400).json({ error: '請輸入新場次名稱' });
      }

      const existing = await sql`
        SELECT id FROM inspection_sessions WHERE session_name = ${cleanName} LIMIT 1
      `;
      if (existing.length > 0) {
        return res.status(409).json({ error: '場次名稱已存在：' + cleanName });
      }

      const inserted = await sql`
        INSERT INTO inspection_sessions (session_name)
        VALUES (${cleanName})
        RETURNING id
      `;
      await seedDefaultClasses(sql, inserted[0].id);

      const allRows = await sql`
        SELECT session_name FROM inspection_sessions ORDER BY id DESC
      `;
      return res.status(200).json({
        sessions: allRows.map(r => r.session_name)
      });
    }

    return res.status(405).json({ error: '不支援的請求方法' });
  } catch (err) {
    console.error('sessions api error:', err);
    return res.status(500).json({ error: err.message || '伺服器內部錯誤' });
  }
};
