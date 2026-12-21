// WealthLens Multi-Source Daily Sync (Node 22, zero external packages)
// Pulls: AMFI NAVs, Frankfurter USD/INR, RBI RSS, Economic Times Markets RSS,
//        Google News India RSS + generates plain-English Gemini Helium briefs.

import fs from 'node:fs';

const DEMO_PATH = './data/market_demo.json';
const LIVE_OUT = './data/market_live.json';
const AI_OUT = './data/ai_briefs.json';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-helium';
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';

const stripCdata = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const decodeHtml = (s) => stripCdata(s)
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/\s+/g, ' ').trim();

function parseRss(xml, sourceLabel, defaultSymbol = 'MACRO', max = 4) {
  const items = [];
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const b of blocks.slice(0, max)) {
    const title = decodeHtml((b.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
    const url = decodeHtml((b.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
    const pubRaw = decodeHtml((b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
    const desc = decodeHtml((b.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]).slice(0, 180);
    const src = decodeHtml((b.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1]) || sourceLabel;
    if (!title) continue;
    const d = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
    const low = title.toLowerCase();
    const sentiment = /surge|jump|rise|profit|cut|gain|record|approval/.test(low) ? 'POSITIVE'
      : /fall|crash|drop|hike|loss|inflation|penalty|risk|plunge/.test(low) ? 'NEGATIVE' : 'CAUTIOUS';
    items.push({ id: `rss_${items.length}_${Date.now()}`, symbol: defaultSymbol, title, summary: desc, url, sourceName: src, publishedAt, sentiment });
  }
  return items;
}

async function safeText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'WealthLensPersonalBot/1.0' }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

function amfiDateToIso(ddmmyyyy) {
  const m = String(ddmmyyyy || '').match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function fetchNav(code) {
  const json = JSON.parse(await safeText(`https://api.mfapi.in/mf/${encodeURIComponent(code)}/latest`));
  const row = json?.data?.[0];
  const nav = Number(row?.nav);
  if (!row || !Number.isFinite(nav) || nav <= 0) throw new Error('Bad NAV');
  return { nav: Number(nav.toFixed(4)), date: amfiDateToIso(row.date) || new Date().toISOString().slice(0, 10), sourceName: 'AMFI / MFapi.in' };
}

async function fetchUsdInr() {
  const json = JSON.parse(await safeText('https://api.frankfurter.dev/v2/rate/usd/inr'));
  const rate = Number(json?.rate);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Bad FX');
  return { usdInr: Number(rate.toFixed(2)), asOfDate: json.date || new Date().toISOString().slice(0, 10), sourceName: 'Frankfurter / Central Bank FX + RBI Ref' };
}

async function generatePlainEnglishBriefs(demo, liveNavs, news) {
  if (!GEMINI_KEY) return null;
  const assets = [
    ...demo.stocks.map((x) => ({ symbol: x.symbol, type: 'STOCK', name: x.name, pe: x.pe, normalPe: x.pe5yMedian, roce: x.rocePct, debt: x.debtToEquity, pledge: x.promoterPledgePct })),
    ...demo.mutualFunds.map((x) => ({ symbol: x.symbol, type: 'MF', name: x.name, roll5y: x.rolling5y, feePct: x.expenseRatioPct, worstDrop: x.maxDrawdownPct, nav: liveNavs[x.symbol]?.nav || x.navInr })),
    ...demo.etfs.map((x) => ({ symbol: x.symbol, type: 'ETF', name: x.name, price: x.marketPriceInr, realValue: x.inavInr, feePct: x.expenseRatioPct })),
    ...demo.bonds.map((x) => ({ symbol: x.symbol, type: 'BOND', name: x.name, ytm: x.ytmPct, yearsLeft: x.residualTenureYrs }))
  ];

  const prompt = [
    'Explain each Indian investment to a TOTAL BEGINNER with zero finance background.',
    'RULES: Use everyday, friendly English (NO unexplained jargon like ROCE/iNAV/duration). NEVER promise guaranteed returns. NEVER invent numbers — cite ONLY the JSON below and headlines.',
    'Output JSON ONLY: {"briefs":{"<SYMBOL>":{"sentimentLabel":"POSITIVE|NEUTRAL|CAUTIOUS|NEGATIVE","bullCase":["simple pro 1","simple pro 2"],"bearCase":["simple risk 1","simple risk 2"],"macroSynthesis":"1 short everyday sentence linking news/economy"}}}',
    `MACRO: ${JSON.stringify(demo.macro)}`,
    `LATEST HEADLINES: ${JSON.stringify(news.slice(0, 10).map((n) => n.title))}`,
    `ASSETS: ${JSON.stringify(assets)}`
  ].join('\n');

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.25, responseMimeType: 'application/json' } }),
    signal: AbortSignal.timeout(90000)
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const raw = (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const parsed = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());
  const out = {};
  for (const [k, v] of Object.entries(parsed?.briefs || {})) {
    out[k] = {
      modelUsed: GEMINI_MODEL,
      sentimentLabel: ['POSITIVE', 'NEUTRAL', 'CAUTIOUS', 'NEGATIVE'].includes(v.sentimentLabel) ? v.sentimentLabel : 'NEUTRAL',
      bullCase: Array.isArray(v.bullCase) ? v.bullCase.slice(0, 2).map(String) : [],
      bearCase: Array.isArray(v.bearCase) ? v.bearCase.slice(0, 2).map(String) : [],
      macroSynthesis: String(v.macroSynthesis || '')
    };
  }
  return { meta: { modelUsed: GEMINI_MODEL, generatedAt: new Date().toISOString() }, briefs: out };
}

async function main() {
  const demo = JSON.parse(fs.readFileSync(DEMO_PATH, 'utf8'));
  const navs = {};
  for (const mf of demo.mutualFunds) {
    try { navs[mf.symbol] = await fetchNav(mf.symbol); } catch (e) { console.warn(`NAV skip ${mf.symbol}: ${e.message}`); }
  }

  let macro = null;
  try {
    const fx = await fetchUsdInr();
    macro = { ...demo.macro, usdInr: fx.usdInr, asOfDate: fx.asOfDate, sourceName: fx.sourceName };
    console.log(`FX OK USD/INR = ${fx.usdInr}`);
  } catch (e) { console.warn(`FX skip: ${e.message}`); }

  const rssSources = [
    ['https://rbi.org.in/pressreleases_rss.xml', 'RBI Official', 'MACRO', 3],
    ['https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', 'Economic Times', 'MACRO', 4],
    ['https://news.google.com/rss/search?q=India+stock+market+mutual+fund+OR+Nifty+50&hl=en-IN&gl=IN&ceid=IN:en', 'India Markets News', 'MACRO', 4],
    ['https://news.google.com/rss/search?q=TCS+OR+HDFC+Bank+OR+ICICI+Bank+NSE&hl=en-IN&gl=IN&ceid=IN:en', 'Stock News', 'TCS', 2]
  ];
  const news = [];
  for (const [url, label, sym, max] of rssSources) {
    try {
      const items = parseRss(await safeText(url), label, sym, max);
      news.push(...items);
      console.log(`RSS OK ${label}: ${items.length}`);
    } catch (e) { console.warn(`RSS skip ${label}: ${e.message}`); }
  }

  fs.writeFileSync(LIVE_OUT, JSON.stringify({ updatedAt: new Date().toISOString(), navs, macro, news }, null, 2) + '\n');
  try {
    const ai = await generatePlainEnglishBriefs(demo, navs, news);
    if (ai) fs.writeFileSync(AI_OUT, JSON.stringify(ai, null, 2) + '\n');
  } catch (e) { console.warn(`AI skip: ${e.message}`); }
}

main().catch((e) => { console.error(e); process.exit(1); });
