const http = require('http');
const KEY = process.env.OPENROUTER_API_KEY;
const TOKEN = process.env.APP_TOKEN || '';
const MODELS = (process.env.MODELS || 'nvidia/nemotron-3.5-lightning:free,google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free,nvidia/nemotron-3-ultra-550b-a55b:free').split(',');

async function gemini(system, prompt, json) {
  let last = '';
  for (const m of MODELS) {
    for (let a = 0; a < 2; a++) {
      const body = { model: m, messages: [{ role: 'system', content: system + (json ? ' Reply with valid JSON only, no markdown fences.' : '') }, { role: 'user', content: prompt }] };
      let r, t;
      try {
        r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify(body) });
        t = await r.text();
      } catch (e) { last = String(e); continue; }
      if (r.ok) { try { const x = JSON.parse(t).choices?.[0]?.message?.content || ''; if (x) return x.replace(/^```(?:json)?\s*|\s*```$/g, json ? '' : '$&'); } catch {} last = 'empty'; continue; }
      last = r.status + ' ' + t.slice(0, 200);
      if (r.status === 429 || r.status >= 500) await new Promise(s => setTimeout(s, 2500)); else break;
    }
  }
  throw new Error('model failed: ' + last);
}

const LEAD = 'You are the Lead agent of an AI team. Reply in the same language as the user task (Egyptian Arabic if the task is Arabic).';
async function runTeam(task) {
  const steps = [];
  const planRaw = await gemini(LEAD, `Task: ${task}\n\nSplit this into 2 to 4 subtasks for specialist worker agents. Return JSON only: {"workers":[{"role":"short role name","job":"precise instruction"}]}`, true);
  let plan; try { plan = JSON.parse(planRaw); } catch { plan = { workers: [{ role: 'Worker', job: task }] }; }
  const workers = (plan.workers || []).slice(0, 4);
  steps.push({ agent: 'Lead', text: 'Plan: ' + workers.map(w => w.role).join(', ') });
  const results = await Promise.all(workers.map(async w => {
    const out = await gemini(`You are the "${w.role}" agent in a team. Do only your part, concisely.`, `Overall task: ${task}\nYour job: ${w.job}`);
    return { agent: w.role, text: out };
  }));
  steps.push(...results);
  const review = await gemini(LEAD, `Task: ${task}\n\nWorker results:\n${results.map(r => `## ${r.agent}\n${r.text}`).join('\n\n')}\n\nReview the results, fix gaps or contradictions, and write the final answer for the user.`);
  steps.push({ agent: 'Lead (final)', text: review });
  return { final: review, steps };
}

const PAGE = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>فريق الوكلاء</title>
<style>body{font-family:sans-serif;margin:0;background:#0f1115;color:#eee;padding:14px}textarea{width:100%;height:110px;font-size:16px;border-radius:10px;padding:10px;box-sizing:border-box}button{width:100%;padding:14px;font-size:18px;border:0;border-radius:10px;background:#4f8cff;color:#fff;margin-top:8px}.s{background:#1a1d24;border-radius:10px;padding:10px;margin-top:10px;white-space:pre-wrap}.s b{color:#7fb0ff}.f{border:1px solid #4f8cff}</style>
<h2>🤖 فريق الوكلاء</h2><textarea id=t placeholder="اكتب المهمة..."></textarea><button id=b>ابدأ</button><div id=o></div>
<script>const tk=new URLSearchParams(location.search).get('t')||'';b.onclick=async()=>{o.innerHTML='<div class=s>القائد بيوزع الشغل على الفريق...</div>';b.disabled=true;try{const r=await fetch('/api/team?t='+encodeURIComponent(tk),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({task:t.value})});const j=await r.json();if(j.error)throw new Error(j.error);o.innerHTML='<div class="s f"><b>النتيجة النهائية</b>\\n'+esc(j.final)+'</div>'+j.steps.map(s=>'<div class=s><b>'+esc(s.agent)+'</b>\\n'+esc(s.text)+'</div>').join('')}catch(e){o.innerHTML='<div class=s>خطأ: '+esc(e.message)+'</div>'}b.disabled=false};function esc(x){return String(x).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))}</script></html>`;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/health') { res.end('ok'); return; }
  if (TOKEN && u.searchParams.get('t') !== TOKEN) { res.statusCode = 403; res.end('forbidden'); return; }
  if (req.method === 'GET' && u.pathname === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(PAGE); return; }
  if (req.method === 'POST' && u.pathname === '/api/team') {
    let b = ''; for await (const c of req) b += c;
    res.setHeader('Content-Type', 'application/json');
    try { const { task } = JSON.parse(b); if (!task || task.length > 2000) throw new Error('bad task'); res.end(JSON.stringify(await runTeam(task))); }
    catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: e.message })); }
    return;
  }
  res.statusCode = 404; res.end('not found');
}).listen(process.env.PORT || 3000);
