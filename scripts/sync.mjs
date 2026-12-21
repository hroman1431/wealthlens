// WealthLens Multi-Source Daily Sync (Node 22, zero external packages)
// Fetches: AMFI NAVs, Frankfurter USD/INR, RBI RSS, Economic Times RSS,
//          Google News India RSS + plain-English Gemini Helium briefs & news playbooks.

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

// Must match newsKey() in js/explain.js exactly
function newsKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 60);
}

function parseRss(xml, sourceLabel, defaultSymbol = 'MACRO', max = 4) {
  const items = [];
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  for (const b of blocks.slice(0, max)) {
    const title = decodeHtml((b.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]);
    const url = decodeHtml((b.match(/<link>([\s\S]*?)<\/link>/i) || [])[1]);
    const pubRaw = decodeHtml((b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1]);
    const desc = decodeHtml((b.match(/<description>([\s\S]*?)<\/description>/i) || [])[1]).slice(0, 200);
    const src = decodeHtml((b.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1]) || sourceLabel;
    if (!title) continue;
    const d = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(d.getTime())
      ? new Date().toISOString().slice(0, 10)
      : d.toISOString().slice(0, 10);
    const low = title.toLowerCase();
    const sentiment = /surge|jump|rise|profit|cut|gain|record|approval|growth/.test(low) ? 'POSITIVE'
      : /fall|crash|drop|hike|loss|inflation|penalty|risk|plunge/.test(low) ? 'NEGATIVE' : 'CAUTIOUS';
    items.push({
      id: `rss_${newsKey(title).slice(0, 16)}`,
      symbol: defaultSymbol,
      title,
      summary: desc,
      url,
      sourceName: src,
      publishedAt,
      sentiment
    });
  }
  return items;
}

async function safeText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'WealthLensPersonalBot/1.0' },
    signal: AbortSignal.timeout(12000)
  });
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
  if (!row || !Number.isFinite(nav) || nav <= 0) throw new Error('Invalid NAV');
  return {
    nav: Number(nav.toFixed(4)),
    date: amfiDateToIso(row.date) || new Date().toISOString().slice(0, 10),
    sourceName: 'AMFI / MFapi.in'
  };
}

async function fetchUsdInr() {
  const json = JSON.parse(await safeText('https://api.frankfurter.dev/v2/rate/usd/inr'));
  const rate = Number(json?.rate);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Invalid FX');
  return {
    usdInr: Number(rate.toFixed(2)),
    asOfDate: json.date || new Date().toISOString().slice(0, 10),
    sourceName: 'Frankfurter Central Bank FX + RBI Ref'
  };
}

async function generatePlainEnglishAi(demo, liveNavs, macro, allNews) {
  if (!GEMINI_KEY) {
    console.log('GEMINI_API_KEY not set — skipping AI step.');
    return null;
  }

  const assets = [
    ...demo.stocks.map((x) => ({
      symbol: x.symbol, type: 'STOCK', name: x.name,
      pe: x.pe, normalPe: x.pe5yMedian, roce: x.rocePct, debt: x.debtToEquity, pledge: x.promoterPledgePct
    })),
    ...demo.mutualFunds.map((x) => ({
      symbol: x.symbol, type: 'MF', name: x.name,
      roll5y: x.rolling5y, feePct: x.expenseRatioPct, worstDrop: x.maxDrawdownPct,
      nav: liveNavs[x.symbol]?.nav || x.navInr
    })),
    ...demo.etfs.map((x) => ({
      symbol: x.symbol, type: 'ETF', name: x.name,
      price: x.marketPriceInr, realValue: x.inavInr, feePct: x.expenseRatioPct
    })),
    ...demo.bonds.map((x) => ({
      symbol: x.symbol, type: 'BOND', name: x.name,
      ytm: x.ytmPct, yearsLeft: x.residualTenureYrs
    }))
  ];

  // Deduplicate news and include up to 12 headlines for action playbooks
  const seen = new Set();
  const headlines = [];
  for (const n of allNews) {
    const k = newsKey(n.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    headlines.push({ key: k, title: n.title, summary: n.summary || '' });
    if (headlines.length >= 12) break;
  }

  const prompt = [
    'You are a calm, responsible financial educator writing for a TOTAL BEGINNER in India.',
    'STRICT RULES:',
    '1. Use plain, everyday English — NO unexplained jargon (avoid ROCE, iNAV, duration, alpha, etc.).',
    '2. NEVER promise guaranteed returns. NEVER push gambling, leverage, or going all-in on one news story.',
    '3. For newsInsights, explain responsibly how a normal investor can use (or wisely ignore!) that news: check emergency cash first, account for taxes, stagger buys, diversify.',
    '4. NEVER invent stock prices, returns, yields, or dates. Cite ONLY the JSON below.',
    '5. Output valid JSON ONLY matching exactly:',
    '{"briefs":{"<SYMBOL>":{"sentimentLabel":"POSITIVE|NEUTRAL|CAUTIOUS|NEGATIVE","bullCase":["simple pro 1","simple pro 2"],"bearCase":["simple risk 1","simple risk 2"],"macroSynthesis":"1 short everyday sentence"}},"newsInsights":{"<headline.key>":{"actionType":"STAY_CALM|STUDY_OPPORTUNITY|REVIEW_RISK|REBALANCE_CHECK|LOCK_SAFETY","horizonImpact":"SHORT_TERM_NOISE|MEDIUM_TERM_TREND|LONG_TERM_SHIFT","whyItMatters":"1 simple sentence","suggestedSteps":["step 1","step 2","step 3"],"trapToAvoid":"1 common beginner mistake","whoShouldIgnore":"1 short sentence","linkedSymbols":["SYMBOL from ASSETS only"]}}}',
    '',
    `MACRO: ${JSON.stringify(macro || demo.macro)}`,
    `HEADLINES: ${JSON.stringify(headlines)}`,
    `ASSETS: ${JSON.stringify(assets)}`
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.25, responseMimeType: 'application/json' }
    }),
    signal: AbortSignal.timeout(90000)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  const payload = await res.json();
  const raw = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const parsed = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());

  const allowedSent = new Set(['POSITIVE', 'NEUTRAL', 'CAUTIOUS', 'NEGATIVE']);
  const allowedAct = new Set(['STAY_CALM', 'STUDY_OPPORTUNITY', 'REVIEW_RISK', 'REBALANCE_CHECK', 'LOCK_SAFETY']);
  const allowedHor = new Set(['SHORT_TERM_NOISE', 'MEDIUM_TERM_TREND', 'LONG_TERM_SHIFT']);
  const validSyms = new Set(assets.map((a) => a.symbol));

  const briefs = {};
  for (const [k, v] of Object.entries(parsed?.briefs || {})) {
    if (!v || typeof v !== 'object') continue;
    briefs[k] = {
      modelUsed: GEMINI_MODEL,
      sentimentLabel: allowedSent.has(v.sentimentLabel) ? v.sentimentLabel : 'NEUTRAL',
      bullCase: Array.isArray(v.bullCase) ? v.bullCase.slice(0, 2).map(String) : [],
      bearCase: Array.isArray(v.bearCase) ? v.bearCase.slice(0, 2).map(String) : [],
      macroSynthesis: String(v.macroSynthesis || '')
    };
  }

  const newsInsights = {};
  for (const [k, v] of Object.entries(parsed?.newsInsights || {})) {
    if (!v || typeof v !== 'object') continue;
    newsInsights[k] = {
      actionType: allowedAct.has(v.actionType) ? v.actionType : 'STAY_CALM',
      horizonImpact: allowedHor.has(v.horizonImpact) ? v.horizonImpact : 'SHORT_TERM_NOISE',
      whyItMatters: String(v.whyItMatters || ''),
      suggestedSteps: Array.isArray(v.suggestedSteps) ? v.suggestedSteps.slice(0, 3).map(String) : [],
      trapToAvoid: String(v.trapToAvoid || ''),
      whoShouldIgnore: String(v.whoShouldIgnore || ''),
      linkedSymbols: Array.isArray(v.linkedSymbols) ? v.linkedSymbols.filter((s) => validSyms.has(s)).slice(0, 3) : []
    };
  }

  return {
    meta: {
      modelUsed: GEMINI_MODEL,
      generatedAt: new Date().toISOString(),
      assetCount: Object.keys(briefs).length,
      newsInsightCount: Object.keys(newsInsights).length
    },
    briefs,
    newsInsights
  };
}

async function main() {
  const demo = JSON.parse(fs.readFileSync(DEMO_PATH, 'utf8'));

  // 1. Live AMFI Mutual Fund NAVs
  const navs = {};
  let navOk = 0;
  for (const mf of demo.mutualFunds) {
    try {
      navs[mf.symbol] = await fetchNav(mf.symbol);
      navOk++;
      console.log(`NAV OK ${mf.symbol}: ₹${navs[mf.symbol].nav} (${navs[mf.symbol].date})`);
    } catch (e) {
      console.warn(`NAV SKIP ${mf.symbol}: ${e.message}`);
    }
  }

  // 2. Live Central-Bank USD/INR Exchange Rate
  let macro = null;
  try {
    const fx = await fetchUsdInr();
    macro = { ...demo.macro, usdInr: fx.usdInr, asOfDate: fx.asOfDate, sourceName: fx.sourceName };
    console.log(`FX OK USD/INR = ₹${fx.usdInr} (${fx.asOfDate})`);
  } catch (e) {
    console.warn(`FX SKIP: ${e.message}`);
  }

  // 3. Multi-Source Public RSS Feeds (RBI, ET, Google News India)
  const rssSources = [
    ['https://rbi.org.in/pressreleases_rss.xml', 'RBI Official', 'MACRO', 3],
    ['https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', 'Economic Times', 'MACRO', 4],
    ['https://news.google.com/rss/search?q=India+stock+market+mutual+fund+Nifty+50&hl=en-IN&gl=IN&ceid=IN:en', 'India Markets News', 'MACRO', 4],
    ['https://news.google.com/rss/search?q=TCS+OR+HDFC+Bank+OR+ICICI+Bank+OR+ITC+NSE&hl=en-IN&gl=IN&ceid=IN:en', 'Stock News', 'MACRO', 2],
    ['https://news.google.com/rss/search?q=RBI+government+bond+OR+T-Bill+OR+gold+ETF+India&hl=en-IN&gl=IN&ceid=IN:en', 'Bonds & Gold News', 'MACRO', 2]
  ];

  const news = [];
  for (const [url, label, sym, max] of rssSources) {
    try {
      const items = parseRss(await safeText(url), label, sym, max);
      news.push(...items);
      console.log(`RSS OK ${label}: ${items.length} stories`);
    } catch (e) {
      console.warn(`RSS SKIP ${label}: ${e.message}`);
    }
  }

  fs.writeFileSync(
    LIVE_OUT,
    JSON.stringify({ updatedAt: new Date().toISOString(), navCount: navOk, navs, macro, news }, null, 2) + '\n'
  );
  console.log(`Wrote ${LIVE_OUT} (${navOk} NAVs, ${news.length} stories).`);

  // 4. Plain-English AI Research Briefs + Responsible News Playbooks
  try {
    const ai = await generatePlainEnglishAi(demo, navs, macro, [...news, ...(demo.news || [])]);
    if (ai) {
      fs.writeFileSync(AI_OUT, JSON.stringify(ai, null, 2) + '\n');
      console.log(`Wrote ${AI_OUT} (${ai.meta.assetCount} briefs, ${ai.meta.newsInsightCount} news plans).`);
    }
  } catch (e) {
    console.warn(`AI SKIP (keeping previous file if any): ${e.message}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
