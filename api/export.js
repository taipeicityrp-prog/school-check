const { ensureDbInitialized } = require('./_db');

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: '不支援的請求方法' });
  }

  try {
    const sql = await ensureDbInitialized();
    const requestedSession = String((req.query && req.query.session) || '').trim();

    let sessionRow;
    if (requestedSession) {
      const found = await sql`
        SELECT id, session_name FROM inspection_sessions
        WHERE session_name = ${requestedSession} LIMIT 1
      `;
      sessionRow = found[0];
    } else {
      const latest = await sql`
        SELECT id, session_name FROM inspection_sessions
        ORDER BY id DESC LIMIT 1
      `;
      sessionRow = latest[0];
    }

    if (!sessionRow) {
      return res.status(404).json({ error: '找不到指定的巡查場次' });
    }

    const rows = await sql`
      SELECT *
      FROM classroom_records
      WHERE session_id = ${sessionRow.id}
      ORDER BY class_name ASC
    `;

    const recordByClass = {};
    rows.forEach(r => {
      recordByClass[r.class_name] = r;
    });

    const blocks = [
      { header: '中一Form1', classes: ['1A', '1B', '1C', '1D'] },
      { header: '中二Form2', classes: ['2A', '2B', '2C', '2D'] },
      { header: '中三Form3', classes: ['3A', '3B', '3C', '3D'] }
    ];

    const csvLines = [];

    blocks.forEach(block => {
      const cls = block.classes;
      const recs = cls.map(c => recordByClass[c] || {});

      csvLines.push([block.header, ...cls].map(csvEscape).join(','));
      csvLines.push(['課室日誌對上一次使用', ...recs.map(r => r.last_used_date || '')].map(csvEscape).join(','));
      csvLines.push(['垃圾', ...recs.map(r => r.garbage || 'Good')].map(csvEscape).join(','));
      csvLines.push(['白板筆', ...recs.map(r => r.markers || 'Good')].map(csvEscape).join(','));
      csvLines.push(['行距', ...recs.map(r => r.row_spacing || 'Good')].map(csvEscape).join(','));
      csvLines.push(['擦白板', ...recs.map(r => r.whiteboard || 'Good')].map(csvEscape).join(','));
      csvLines.push(['教師枱整潔', ...recs.map(r => r.teacher_desk || 'Good')].map(csvEscape).join(','));
      csvLines.push(['AI評語', ...recs.map(r => r.ai_comment || '')].map(csvEscape).join(','));
    });

    // 加入 UTF-8 BOM 確保 Excel 開啟繁體中文不亂碼
    const csvContent = '\uFEFF' + csvLines.join('\r\n');
    const filename = `${sessionRow.session_name}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    return res.status(200).send(csvContent);
  } catch (err) {
    console.error('export api error:', err);
    return res.status(500).json({ error: err.message || '匯出失敗' });
  }
};
  
