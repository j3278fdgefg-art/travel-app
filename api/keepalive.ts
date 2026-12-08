// 由 vercel.json 的 crons 排程每日呼叫：對 Supabase 發出一次輕量查詢，
// 讓免費方案不會因連續 7 天無活動而自動暫停專案。
const SUPABASE_URL = 'https://hahfkunuhxwlowkclfdq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_l3G9AaVNSXuVn89_lIJLWg_jzyhBMpW';

export default async function handler(_req: any, res: any) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/trips?select=id&limit=1`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
    });
    // 只要請求有送達 Supabase 就算成功（即使之後權限收緊導致回 4xx，仍計入活動）
    res.status(200).json({ ok: true, supabaseStatus: r.status, at: new Date().toISOString() });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
}
