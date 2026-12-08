const { ensureDbInitialized, verifyAdminPin } = require('./_db');

const VALID_RATINGS = ['Good', 'Average', 'Bad'];
const ITEM_ORDER = ['垃圾', '白板筆', '行距', '擦白板', '教師枱整潔'];

function normalizeRating(val) {
  const s = String(val || '').trim();
  return VALID_RATINGS.includes(s) ? s : 'Good';
}

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureDbInitialized();

    // GET：讀取指定場次的所有班別常規數據
    if (req.method === 'GET') {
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

      const scoreMap = { Good: 3, Average: 2, Bad: 1 };

      const records = rows.map(r => {
        const items = {
          '垃圾': normalizeRating(r.garbage),
          '白板筆': normalizeRating(r.markers),
          '行距': normalizeRating(r.row_spacing),
          '擦白板': normalizeRating(r.whiteboard),
          '教師枱整潔': normalizeRating(r.teacher_desk)
        };

        let totalScore = 0;
        let goodCount = 0;
        let avgCount = 0;
        let badCount = 0;

        Object.values(items).forEach(rating => {
          totalScore += scoreMap[rating] || 0;
          if (rating === 'Good') goodCount++;
          else if (rating === 'Average') avgCount++;
          else if (rating === 'Bad') badCount++;
        });

        return {
          id: r.id,
          form: r.form_name,
          className: r.class_name,
          lastUsed: r.last_used_date || '',
          items: items,
          aiComment: r.ai_comment || '',
          totalScore: totalScore,
          maxScore: 15,
          goodCount: goodCount,
          avgCount: avgCount,
          badCount: badCount
        };
      });

      return res.status(200).json({
        sessionName: sessionRow.session_name,
        records: records
      });
    }

    // PUT / POST：更新班別評分與評語，並記錄至 AI 學習校準資料表
    if (req.method === 'PUT' || req.method === 'POST') {
      if (!verifyAdminPin(req)) {
        return res.status(401).json({ error: '管理員 PIN 碼驗證失敗，無法儲存' });
      }

      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const recordId = Number(body.recordId);
      if (!recordId) {
        return res.status(400).json({ error: '缺少有效的班別紀錄 ID' });
      }

      const lastUsed = String(body.lastUsed || '').trim();
      const aiComment = String(body.aiComment || '').trim();
      const rawItems = body.items || {};
      const cleanItems = {
        '垃圾': normalizeRating(rawItems['垃圾']),
        '白板筆': normalizeRating(rawItems['白板筆']),
        '行距': normalizeRating(rawItems['行距']),
        '擦白板': normalizeRating(rawItems['擦白板']),
        '教師枱整潔': normalizeRating(rawItems['教師枱整潔'])
      };

      const updatedRows = await sql`
        UPDATE classroom_records
        SET
          last_used_date = ${lastUsed},
          garbage = ${cleanItems['垃圾']},
          markers = ${cleanItems['白板筆']},
          row_spacing = ${cleanItems['行距']},
          whiteboard = ${cleanItems['擦白板']},
          teacher_desk = ${cleanItems['教師枱整潔']},
          ai_comment = ${aiComment},
          updated_at = NOW()
        WHERE id = ${recordId}
        RETURNING class_name
      `;

      const className = updatedRows[0]
        ? updatedRows[0].class_name
        : String(body.className || '');
      const sessionName = String(body.sessionName || '');

      // 比對 AI 初判與教師最終評分，寫入 ai_calibration_logs 供日後自我調整
      const aiInitial = body.aiInitialRatings || null;
      let sourceType = '手動評分調整';
      let diffSummary = '教師手動設定基準';

      if (aiInitial && typeof aiInitial === 'object') {
        const diffs = [];
        ITEM_ORDER.forEach(item => {
          const aiVal = normalizeRating(aiInitial[item]);
          const teacherVal = cleanItems[item];
          if (aiVal !== teacherVal) {
            diffs.push(`${item}: AI判${aiVal} → 改為${teacherVal}`);
          }
        });

        if (diffs.length > 0) {
          sourceType = 'AI拍攝覆核(已修正)';
          diffSummary = diffs.join('；');
        } else {
          sourceType = 'AI拍攝覆核(無修改)';
          diffSummary = '完全採納 AI 評分';
        }
      }

      await sql`
        INSERT INTO ai_calibration_logs (
          session_name,
          class_name,
          source_type,
          ai_ratings,
          teacher_ratings,
          diff_summary,
          teacher_comment
        ) VALUES (
          ${sessionName},
          ${className},
          ${sourceType},
          ${aiInitial ? JSON.stringify(aiInitial) : null}::jsonb,
          ${JSON.stringify(cleanItems)}::jsonb,
          ${diffSummary},
          ${aiComment}
        )
      `;

      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: '不支援的請求方法' });
  } catch (err) {
    console.error('records api error:', err);
    return res.status(500).json({ error: err.message || '伺服器內部錯誤' });
  }
};
    
