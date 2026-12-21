// WealthLens Daily Sync (Node 22, zero external packages)
// 1. Fetches real AMFI latest NAVs from api.mfapi.in
// 2. Calls Gemini Helium (public asset metrics only — NEVER personal data)

import fs from 'node:fs';

const DEMO_PATH = './data/market_demo.json';
const LIVE_OUT = './data/market_live.json';
const AI_OUT = './data/ai_briefs.json';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-helium';
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';

function amfiDateToIso(ddmmyyyy) {
  const m = String(ddmmyyyy || '').match(/^(\d{2})-(\d{2})-(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function fetchLatestNav(schemeCode) {
  const url = `https://api.mfapi.in/mf/${encodeURIComponent(schemeCode)}/latest`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const row = json?.data?.[0];
  const nav = Number(row?.nav);
  if (!row || !Number.isFinite(nav) || nav <= 0) throw new Error('Invalid NAV payload');
  return {
    nav: Number(nav.toFixed(4)),
    date: amfiDateToIso(row.date) || new Date().toISOString().slice(0, 10),
    schemeName: json?.meta?.scheme_name || '',
    sourceName: 'AMFI / MFapi.in'
  };
}

function summarizePublicAssets(demo) {
  const items = [];
  for (const s of demo.stocks) {
    items.push({
      symbol: s.symbol, assetClass: 'STOCK', name: s.name, category: s.category,
      pe: s.pe, sectorMedianPe: s.sectorMedianPe, pe5yMedian: s.pe5yMedian,
      roePct: s.roePct, rocePct: s.rocePct, dToE: s.debtToEquity,
      pledgePct: s.promoterPledgePct, rsi14: s.rsi14, isDemo: s.isDemo
    });
  }
  for (const m of demo.mutualFunds) {
    items.push({
      symbol: m.symbol, assetClass: 'MUTUAL_FUND', name: m.name, category: m.category,
      rolling3y: m.rolling3y, rolling5y: m.rolling5y, sharpe: m.sharpe,
      ter: m.expenseRatioPct, maxDd: m.maxDrawdownPct, isDemo: m.isDemo
    });
  }
  for (const e of demo.etfs) {
    const premPct = e.inavInr > 0 ? Number((((e.marketPriceInr - e.inavInr) / e.inavInr) * 100).toFixed(2)) : 0;
    items.push({
      symbol: e.symbol, assetClass: 'ETF', name: e.name, category: e.category,
      trackingErrorPct: e.trackingErrorPct, ter: e.expenseRatioPct,
      iNavPremiumPct: premPct, spreadBps: e.bidAskSpreadBps, isDemo: e.isDemo
    });
  }
  for (const b of demo.bonds) {
    items.push({
      symbol: b.symbol, assetClass: 'GOVT_BOND', name: b.name, type: b.instrumentType,
      ytmPct: b.ytmPct, couponPct: b.couponRatePct, modDuration: b.modifiedDuration,
      maturity: b.maturityDate, isDemo: b.isDemo
    });
  }
  return items;
}

async function generateAiBriefs(demo, liveNavs) {
  if (!GEMINI_KEY) {
    console.log('GEMINI_API_KEY not set — skipping AI brief generation.');
    return null;
  }

  const assets = summarizePublicAssets(demo).map((a) =>
    liveNavs[a.symbol] ? { ...a, liveNavInr: liveNavs[a.symbol].nav, navDate: liveNavs[a.symbol].date } : a
  );

  const prompt = [
    'You are a careful Indian market research analyst.',
    'STRICT ANTI-HALLUCINATION RULES:',
    '1. NEVER invent stock prices, P/E ratios, returns, yields, or dates.',
    '2. NEVER promise guaranteed returns. Use calm, non-advisory language.',
    '3. Reference ONLY the verified JSON numbers provided below and the macro context.',
    '4. Return valid JSON ONLY matching: {"briefs":{"<SYMBOL>":{"sentimentLabel":"POSITIVE|NEUTRAL|CAUTIOUS|NEGATIVE","bullCase":["...","..."],"bearCase":["...","..."],"macroSynthesis":"1-2 concise sentences"}}}',
    '',
    `INDIA MACRO CONTEXT: ${JSON.stringify(demo.macro)}`,
    `PUBLIC ASSETS: ${JSON.stringify(assets)}`
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': GEMINI_KEY
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json'
      }
    }),
    signal: AbortSignal.timeout(90000)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const payload = await res.json();
  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed?.briefs || typeof parsed.briefs !== 'object') {
    throw new Error('Unexpected Gemini JSON shape (missing "briefs").');
  }

  const cleanBriefs = {};
  const allowedSent = new Set(['POSITIVE', 'NEUTRAL', 'CAUTIOUS', 'NEGATIVE']);
  for (const [sym, b] of Object.entries(parsed.briefs)) {
    if (!b || typeof b !== 'object') continue;
    cleanBriefs[sym] = {
      modelUsed: GEMINI_MODEL,
      sentimentLabel: allowedSent.has(b.sentimentLabel) ? b.sentimentLabel : 'NEUTRAL',
      bullCase: Array.isArray(b.bullCase) ? b.bullCase.slice(0, 3).map(String) : [],
      bearCase: Array.isArray(b.bearCase) ? b.bearCase.slice(0, 3).map(String) : [],
      macroSynthesis: String(b.macroSynthesis || '')
    };
  }

  return {
    meta: {
      modelUsed: GEMINI_MODEL,
      generatedAt: new Date().toISOString(),
      assetCount: Object.keys(cleanBriefs).length,
      note: 'Qualitative AI synthesis grounded strictly in repo snapshot metrics. Non-advisory.'
    },
    briefs: cleanBriefs
  };
}

async function main() {
  const demo = JSON.parse(fs.readFileSync(DEMO_PATH, 'utf8'));
  const navs = {};
  let okCount = 0;

  for (const mf of demo.mutualFunds) {
    try {
      navs[mf.symbol] = await fetchLatestNav(mf.symbol);
      okCount++;
      console.log(`NAV OK ${mf.symbol}: ₹${navs[mf.symbol].nav} (${navs[mf.symbol].date})`);
    } catch (err) {
      console.warn(`NAV SKIP ${mf.symbol}: ${err.message}`);
    }
  }

  const liveOut = {
    updatedAt: new Date().toISOString(),
    navCount: okCount,
    navs,
    news: []
  };
  fs.writeFileSync(LIVE_OUT, JSON.stringify(liveOut, null, 2) + '\n');
  console.log(`Wrote ${LIVE_OUT} (${okCount} live AMFI NAVs).`);

  try {
    const aiOut = await generateAiBriefs(demo, navs);
    if (aiOut) {
      fs.writeFileSync(AI_OUT, JSON.stringify(aiOut, null, 2) + '\n');
      console.log(`Wrote ${AI_OUT} (${aiOut.meta.assetCount} briefs via ${GEMINI_MODEL}).`);
    }
  } catch (err) {
    console.warn(`AI Brief step skipped due to error: ${err.message}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
