const { ensureDbInitialized, verifyAdminPin } = require('./_db');

const PREFERRED_GEMINI_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.0-flash'
];

const ITEM_ORDER = ['垃圾', '白板筆', '行距', '擦白板', '教師枱整潔'];

/**
 * 從 Neon 讀取過往教師修正與手動基準紀錄，動態校準 Gemini 評分尺度
 */
async function buildCalibrationPromptContext(sql) {
  const rows = await sql`
    SELECT class_name, source_type, ai_ratings, teacher_ratings, diff_summary, teacher_comment
    FROM ai_calibration_logs
    ORDER BY id DESC
    LIMIT 30
  `;

  if (!rows || rows.length === 0) return '';

  const scoreMap = { Good: 3, Average: 2, Bad: 1 };
  const stricterCount = { '垃圾': 0, '白板筆': 0, '行距': 0, '擦白板': 0, '教師枱整潔': 0 };
  const looserCount = { '垃圾': 0, '白板筆': 0, '行距': 0, '擦白板': 0, '教師枱整潔': 0 };

  const correctedExamples = [];
  const manualExamples = [];

  rows.forEach(r => {
    const className = String(r.class_name || '').trim();
    const diffSummary = String(r.diff_summary || '').trim();
    const comment = String(r.teacher_comment || '').trim();

    const aiObj = typeof r.ai_ratings === 'string'
      ? JSON.parse(r.ai_ratings)
      : r.ai_ratings;
    const teacherObj = typeof r.teacher_ratings === 'string'
      ? JSON.parse(r.teacher_ratings)
      : r.teacher_ratings;

    if (!teacherObj) return;

    if (aiObj) {
      let hasDiff = false;
      ITEM_ORDER.forEach(k => {
        const aScore = scoreMap[aiObj[k]] || 3;
        const tScore = scoreMap[teacherObj[k]] || 3;
        if (tScore < aScore) {
          stricterCount[k]++;
          hasDiff = true;
        } else if (tScore > aScore) {
          looserCount[k]++;
          hasDiff = true;
        }
      });

      if (hasDiff) {
        correctedExamples.push(
          `- [${className} 教師修正案例] AI初判:${JSON.stringify(aiObj)} → 教師最終評定:${JSON.stringify(teacherObj)}（${diffSummary}${comment ? '｜評語：' + comment : ''}）`
        );
      }
    } else if (comment || Object.values(teacherObj).some(v => v !== 'Good')) {
      manualExamples.push(
        `- [${className} 教師手動基準] 評級:${JSON.stringify(teacherObj)}${comment ? '（評語：' + comment + '）' : ''}`
      );
    }
  });

  const tendencyNotes = [];
  ITEM_ORDER.forEach(k => {
    if (stricterCount[k] >= 2 && stricterCount[k] > looserCount[k]) {
      tendencyNotes.push(`• 「${k}」：教師過往曾多次下修 AI 評級（標準較嚴格），若畫面有輕微凌亂或疑慮，請從嚴評為 Average 或 Bad。`);
    } else if (looserCount[k] >= 2 && looserCount[k] > stricterCount[k]) {
      tendencyNotes.push(`• 「${k}」：教師過往曾多次上調 AI 評級（標準較寬容），無明顯違規時請給予 Good。`);
    }
  });

  const selectedExamples = [
    ...correctedExamples.slice(0, 5),
    ...manualExamples.slice(0, 3)
  ].slice(0, 6);

  if (tendencyNotes.length === 0 && selectedExamples.length === 0) {
    return '';
  }

  let contextBlock = '\n\n【本校過往教師評分校準標準（請務必參考並調整本次評分尺度與評語風格）】\n';
  if (tendencyNotes.length > 0) {
    contextBlock += '1. 各項目鬆緊偏差修正：\n' + tendencyNotes.join('\n') + '\n';
  }
  if (selectedExamples.length > 0) {
    contextBlock += '2. 近期教師實際覆核與手動評分參考案例：\n' + selectedExamples.join('\n') + '\n';
  }
  return contextBlock;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: '不支援的請求方法' });
  }

  try {
    if (!verifyAdminPin(req)) {
      return res.status(401).json({ error: '管理員 PIN 碼驗證失敗' });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(500).json({ error: '伺服器尚未設定 GEMINI_API_KEY 環境變數' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length === 0) {
      return res.status(400).json({ error: '請先拍攝或上傳至少一張課室照片' });
    }

    const sql = await ensureDbInitialized();
    const calibrationContext = await buildCalibrationPromptContext(sql);

    const promptText =
      '你是一位香港中學的課室整潔巡查員。請仔細觀察附上的課室現場照片，為以下 5 個項目評級，每個項目只能填寫 "Good"（良好）、"Average"（普通）或 "Bad"（欠佳）：\n' +
      '1. "垃圾"：地面是否有紙屑雜物、垃圾桶是否滿瀉。\n' +
      '2. "白板筆"：白板筆槽內是否有放白板筆且擺放整齊（若照片未拍到筆槽請給 "Good"）。\n' +
      '3. "行距"：學生桌椅行列是否整齊、走廊通道是否暢通。\n' +
      '4. "擦白板"：白板表面是否已擦乾淨、無殘留字跡。\n' +
      '5. "教師枱整潔"：講台教師枱面物品是否擺放整齊、無雜物堆疊。' +
      calibrationContext +
      '\n\n請輸出純 JSON 物件，包含以下欄位：\n' +
      '{"垃圾":"Good","白板筆":"Good","行距":"Good","擦白板":"Good","教師枱整潔":"Good","reason":"用繁體中文具體說明各項目表現或扣分原因（45字內）"}';

    const parts = [{ text: promptText }];
    images.forEach(dataUrl => {
      const match = String(dataUrl).match(/^data:(image\/\w+);base64,(.+)$/);
      if (match) {
        parts.push({
          inlineData: {
            mimeType: match[1],
            data: match[2]
          }
        });
      }
    });

    const errorLogs = [];

    for (const modelName of PREFERRED_GEMINI_MODELS) {
      const endpoint =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      try {
        const apiRes = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: parts }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 450,
              responseMimeType: 'application/json'
            }
          })
        });

        const data = await apiRes.json();

        if (apiRes.ok) {
          const rawReply =
            data.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const jsonMatch = rawReply.match(/\{[\s\S]*\}/);
          if (!jsonMatch) {
            errorLogs.push(`${modelName}: 回傳格式無法解析`);
            continue;
          }

          const parsed = JSON.parse(jsonMatch[0]);
          const validRatings = ['Good', 'Average', 'Bad'];
          const cleanRatings = {};
          ITEM_ORDER.forEach(k => {
            const val = String(parsed[k] || '').trim();
            cleanRatings[k] = validRatings.includes(val) ? val : 'Good';
          });

          return res.status(200).json({
            ratings: cleanRatings,
            reason: parsed.reason || 'Gemini AI 已完成課室影像分析',
            modelUsed: modelName
          });
        } else {
          const errMsg = data.error?.message || JSON.stringify(data).slice(0, 160);
          errorLogs.push(`${modelName} (HTTP ${apiRes.status}): ${errMsg}`);
        }
      } catch (fetchErr) {
        errorLogs.push(`${modelName}: ${fetchErr.message}`);
      }
    }

    return res.status(502).json({
      error: 'Gemini AI 分析失敗：\n' + errorLogs.join('\n')
    });
  } catch (err) {
    console.error('analyze api error:', err);
    return res.status(500).json({ error: err.message || '伺服器內部錯誤' });
  }
};
