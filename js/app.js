// WealthLens — Streamlined Plain-English App Controller
import { loadMarketBundle } from './data.js';
import {
  TAX_YEAR, getNewRegimeSlabs, calcPostTaxBondYield, computeHoldingsFifo
} from './tax.js';
import {
  formatINR, formatCompactINR, xirr, getAssetPrice, getAssetBucket,
  recommendAllocation, scoreAsset, calcFundOverlap, calcSipProjection,
  calcGoalPlan, calcSwp, runStressTest, parseNaturalQuery
} from './quant.js';
import {
  loadState, saveState, exportBackupJson, parseCsvTransactions, logJournalEntry
} from './storage.js';
import {
  friendlyTag, explainMacroItems, explainAssetSimple, explainMetricRows,
  GLOSSARY, NEWS_ACTION_META, HORIZON_META, buildNewsPlaybook
} from './explain.js';

const BUCKET_LABELS = {
  coreEquity: 'Steady Big Companies & Index',
  satelliteEquity: 'Higher-Growth Mid/Small Picks',
  debtBonds: 'Safe Debt & Govt Bonds',
  goldHedge: 'Gold Safety Cushion'
};

let bundle = null;
let state = loadState();
let scores = new Map();
let activeTab = 'today';
let activeCalc = 'sip';
let filter = { goal: 'ALL', assetClass: 'ALL', query: '' };
let overlapSel = { a: 'mf_ppfas', b: 'mf_uti_n50' };
let glossaryQuery = '';
const charts = new Map();

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (id) => document.getElementById(id);
const scoreCls = (v) => v >= 75 ? 'badge-green' : v >= 60 ? 'badge-blue' : v >= 48 ? 'badge-amber' : 'badge-red';

function drawChart(key, canvasId, cfg) {
  if (charts.has(key)) { charts.get(key).destroy(); charts.delete(key); }
  const el = $(canvasId);
  if (!el || typeof window.Chart === 'undefined') return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const txt = dark ? '#cbd5e1' : '#475569';
  const grid = dark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.07)';
  cfg.options = {
    responsive: true, maintainAspectRatio: false,
    plugins: { legend: { labels: { color: txt, boxWidth: 11, font: { size: 11 } } } },
    ...(cfg.type !== 'doughnut' ? {
      scales: {
        x: { ticks: { color: txt, font: { size: 10 } }, grid: { color: grid } },
        y: { ticks: { color: txt, font: { size: 10 } }, grid: { color: grid } }
      }
    } : {})
  };
  charts.set(key, new window.Chart(el, cfg));
}

function recompute() {
  scores.clear();
  for (const a of bundle.allAssets) scores.set(a.id, scoreAsset(a, bundle.macro, state.profile));
}

function getSnap() {
  const today = new Date().toISOString().slice(0, 10);
  const res = computeHoldingsFifo(state.transactions, bundle.assetMap, today, state.profile.marginalTaxSlabPct);
  const invested = res.holdings.reduce((s, h) => s + h.invested, 0);
  const current = res.holdings.reduce((s, h) => s + h.currentValue, 0);
  const unrealized = current - invested;
  const bucketVal = { coreEquity: 0, satelliteEquity: 0, debtBonds: 0, goldHedge: 0 };
  let wDur = 0, wAmt = 0;
  for (const h of res.holdings) {
    bucketVal[getAssetBucket(h.asset)] += h.currentValue;
    if (h.asset.assetClass === 'GOVT_BOND' && h.asset.instrumentType !== 'SGB') {
      wDur += h.currentValue * Number(h.asset.modifiedDuration || 0);
      wAmt += h.currentValue;
    }
  }
  const cfs = state.transactions
    .filter((t) => ['BUY', 'SIP', 'SELL', 'DIVIDEND', 'COUPON'].includes(t.type))
    .map((t) => ({
      date: t.date,
      amount: (t.type === 'BUY' || t.type === 'SIP')
        ? -(Number(t.qty) * Number(t.price) + Number(t.fees || 0))
        : Number(t.qty || 1) * Number(t.price) - Number(t.fees || 0)
    }));
  if (current > 0) cfs.push({ date: today, amount: current });
  return {
    ...res, invested, current, unrealized,
    returnPct: invested > 0 ? (unrealized / invested) * 100 : 0,
    portXirr: cfs.length >= 2 && current > 0 ? xirr(cfs) : null,
    bucketVal, avgBondDuration: wAmt > 0 ? wDur / wAmt : 3.2
  };
}

function getDrifts(snap, target) {
  if (snap.current <= 0) return [];
  return ['coreEquity', 'satelliteEquity', 'debtBonds', 'goldHedge']
    .map((k) => {
      const actualPct = (snap.bucketVal[k] / snap.current) * 100;
      return { key: k, label: BUCKET_LABELS[k], actualPct, targetPct: target[k], diff: actualPct - target[k] };
    })
    .filter((d) => Math.abs(d.diff) >= 5);
}

function setTab(tab) {
  activeTab = tab;
  document.querySelectorAll('[id^="view-"]').forEach((el) => el.classList.add('hidden'));
  $(`view-${tab}`)?.classList.remove('hidden');
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function goDiscover(goal = 'ALL', cls = 'ALL') {
  filter = { goal, assetClass: cls, query: '' };
  setTab('discover');
}

function openModal(html) { $('modalSheet').innerHTML = html; $('modalBackdrop').classList.remove('hidden'); }
function closeModal() { $('modalBackdrop').classList.add('hidden'); $('modalSheet').innerHTML = ''; }

function render() {
  recompute();
  if (activeTab === 'today') renderToday();
  else if (activeTab === 'discover') renderDiscover();
  else if (activeTab === 'money') renderMoney();
  else if (activeTab === 'learn') renderLearn();
  else if (activeTab === 'profile') renderProfile();
}

function bindLinks(root) {
  root.querySelectorAll('[data-open-asset]').forEach((el) => (el.onclick = () => openBrief(el.dataset.openAsset)));
  root.querySelectorAll('[data-open-news]').forEach((el) => (el.onclick = () => openNewsPlaybook(Number(el.dataset.openNews))));
  root.querySelectorAll('[data-go]').forEach((el) => (el.onclick = () => setTab(el.dataset.go)));
  root.querySelectorAll('[data-discover]').forEach((el) => (el.onclick = () => goDiscover(el.dataset.discover, el.dataset.cls || 'ALL')));
}

function newsRowHtml(n, idx) {
  const pb = buildNewsPlaybook(n, bundle.newsInsights, bundle.allAssets);
  const am = NEWS_ACTION_META[pb.actionType] || NEWS_ACTION_META.STAY_CALM;
  const hm = HORIZON_META[pb.horizonImpact] || HORIZON_META.SHORT_TERM_NOISE;
  return `
    <div class="list-item" data-open-news="${idx}">
      <div style="min-width:0;">
        <div class="bold small">${esc(n.title)}</div>
        <div class="metric-help">${esc(pb.whyItMatters)}</div>
        <div class="row mt-8" style="gap:5px;">
          <span class="badge ${am.cls}">${esc(am.label)}</span>
          <span class="badge ${hm.cls}">${esc(hm.label)}</span>
          <span class="badge badge-muted">${esc(n.sourceName)} · ${esc(n.publishedAt)}</span>
          ${pb.isAi ? '<span class="badge badge-blue">AI Plan</span>' : ''}
        </div>
      </div>
      <span class="small bold" style="color:var(--accent); white-space:nowrap;">Plan →</span>
    </div>`;
}

// ======================= 1. TODAY =======================
function renderToday() {
  const el = $('view-today');
  const snap = getSnap();
  const target = recommendAllocation(state.profile);
  const drifts = getDrifts(snap, target);
  const top = [...bundle.allAssets]
    .map((a) => ({ a, s: scores.get(a.id) }))
    .filter((x) => x.s.actionTag !== 'AVOID_HIGH_RISK')
    .sort((x, y) => y.s.total - x.s.total)
    .slice(0, 4);

  const macroCards = explainMacroItems(bundle.macro);
  const nextGoal = target.emergencyWarning ? 'SAFE' : drifts.some((d) => d.diff < -5 && d.key === 'debtBonds') ? 'STEADY' : 'GROW';
  const nextText = target.emergencyWarning
    ? `First fill your safety cash (${target.emergencyMonths.toFixed(1)} of 6 months). Tap for safe govt options.`
    : drifts.length > 0
      ? `${drifts[0].label} is off by ${Math.abs(drifts[0].diff).toFixed(0)}%. Redirect your next deposit there.`
      : `Explore top-scored ideas aligned with your ${state.profile.riskProfile.toLowerCase()} comfort level.`;

  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>Your 3-Step Money Checkup</span><span class="badge badge-muted">Start Here</span></div>
      <div class="grid-3">
        <div class="alert-box step-card ${target.emergencyWarning ? 'warn-step' : ''}" data-go="profile">
          <div class="kpi-label">Step 1 · Safety Cash</div>
          <div class="bold num mt-8">${target.emergencyMonths.toFixed(1)} / 6 months ${target.emergencyWarning ? '⚠️' : '✅'}</div>
          <div class="metric-help">${target.emergencyWarning ? 'Keep 6 months expenses safe before risking money in stocks.' : 'Solid buffer! You can invest extra cash calmly.'}</div>
        </div>
        <div class="alert-box step-card" data-go="money">
          <div class="kpi-label">Step 2 · Your Money Now</div>
          <div class="bold num mt-8">${snap.current > 0 ? formatCompactINR(snap.current) : 'Add or Try Demo'}</div>
          <div class="metric-help">${snap.current > 0 ? `${snap.unrealized >= 0 ? 'Up' : 'Down'} ${formatCompactINR(Math.abs(snap.unrealized))} overall. Tap to check balance & taxes.` : 'Load sample holdings or add yours to unlock health checks.'}</div>
        </div>
        <div class="alert-box step-card" data-discover="${nextGoal}">
          <div class="kpi-label">Step 3 · Next Smart Move</div>
          <div class="bold mt-8">${target.emergencyWarning ? 'Park Cash Safely →' : drifts.length ? 'Rebalance Gently →' : 'See Top Ideas →'}</div>
          <div class="metric-help">${esc(nextText)}</div>
        </div>
      </div>
      ${snap.holdings.length === 0 ? `<div class="mt-12"><button class="btn btn-primary btn-sm" id="btnQuickDemo">Try with Sample ₹ Portfolio</button></div>` : ''}
    </div>

    <div class="card">
      <div class="card-title"><span>Today's News → Responsible Action</span><button class="btn btn-sm" data-go="learn">All ${bundle.news.length} →</button></div>
      ${bundle.news.slice(0, 2).map((n, i) => newsRowHtml(n, i)).join('')}
    </div>

    <div class="card">
      <div class="card-title"><span>Top Picks Explained Simply</span><button class="btn btn-sm" data-go="discover">See All ${bundle.allAssets.length} →</button></div>
      ${top.map(({ a, s }) => {
        const tag = friendlyTag(s.actionTag);
        return `
          <div class="list-item" data-open-asset="${esc(a.id)}">
            <div style="min-width:0;">
              <div class="bold">${esc(a.name)}</div>
              <div class="metric-help">${esc(explainAssetSimple(a, s, bundle.macro, state.profile.marginalTaxSlabPct))}</div>
              <div class="row mt-8" style="gap:5px;">
                <span class="badge ${tag.cls}">${esc(tag.label)}</span>
                <span class="badge badge-muted">${esc(a.assetClass.replace('_', ' '))}</span>
                ${a.isDemo ? '<span class="badge badge-demo">Sample</span>' : '<span class="badge badge-blue">Live/Ref</span>'}
              </div>
            </div>
            <div style="text-align:right;">
              <span class="score-pill ${scoreCls(s.total)}">${s.total}</span>
              <div class="small muted mt-8">/ 100</div>
            </div>
          </div>`;
      }).join('')}
    </div>

    <div class="card">
      <div class="card-title"><span>India Economy — What It Means For You</span><span class="badge badge-muted num">${esc(bundle.macro.asOfDate)}</span></div>
      <div class="grid-3">
        ${macroCards.map((mc) => `
          <div class="alert-box">
            <div class="between"><span class="small bold">${esc(mc.title)}</span><span class="badge ${mc.pill.cls}">${esc(mc.pill.text)}</span></div>
            <div class="kpi-val num" style="font-size:1.15rem;">${esc(mc.value)}</div>
            <div class="metric-help">${esc(mc.meaning)}</div>
          </div>`).join('')}
      </div>
      <div class="small muted mt-8">Source: ${esc(bundle.macro.sourceName)}</div>
    </div>
  `;

  $('btnQuickDemo')?.addEventListener('click', () => {
    state.transactions = structuredClone(bundle.demoTransactions);
    saveState(state); renderToday();
  });
  bindLinks(el);
}

// ======================= 2. DISCOVER =======================
function renderDiscover() {
  const el = $('view-discover');
  const goals = [
    ['ALL', 'All Goals'], ['SAFE', 'Keep Safe (<1 yr)'], ['STEADY', 'Steady (1–3 yrs)'],
    ['GROW', 'Grow Wealth (5+ yrs)'], ['TAX', 'Save Tax'], ['GOLD', 'Gold Backup']
  ];
  const parsed = filter.query ? parseNaturalQuery(filter.query) : null;
  let sipBox = '';
  let list = [...bundle.allAssets];

  if (parsed?.mode === 'SIP_PLAN') {
    const al = recommendAllocation({ ...state.profile, riskProfile: parsed.risk, horizonYears: parsed.years });
    sipBox = `
      <div class="alert-box alert-info">
        <strong>Simple Monthly Plan for ${formatINR(parsed.amount)}/mo (${parsed.years} yrs · ${parsed.risk}):</strong>
        <div class="stack mt-8" style="gap:5px;">
          <div class="between small"><span>Big Steady Companies / Index (${al.coreEquity}%)</span><strong class="num">${formatINR(parsed.amount * al.coreEquity / 100)}</strong></div>
          <div class="between small"><span>Higher-Growth Mid/Small (${al.satelliteEquity}%)</span><strong class="num">${formatINR(parsed.amount * al.satelliteEquity / 100)}</strong></div>
          <div class="between small"><span>Safe Govt Bonds / Debt (${al.debtBonds}%)</span><strong class="num">${formatINR(parsed.amount * al.debtBonds / 100)}</strong></div>
          <div class="between small"><span>Gold Safety Cushion (${al.goldHedge}%)</span><strong class="num">${formatINR(parsed.amount * al.goldHedge / 100)}</strong></div>
        </div>
        <div class="metric-help">Illustrative split — not guaranteed returns.</div>
      </div>`;
  } else {
    if (filter.assetClass !== 'ALL') list = list.filter((a) => a.assetClass === filter.assetClass);
    if (filter.goal === 'SAFE') list = list.filter((a) => a.horizon === 'SHORT' || a.instrumentType === 'T_BILL');
    else if (filter.goal === 'STEADY') list = list.filter((a) => a.horizon === 'MEDIUM' || ['FRSB', 'G_SEC', 'SDL'].includes(a.instrumentType));
    else if (filter.goal === 'GROW') list = list.filter((a) => a.horizon === 'LONG' && ['STOCK', 'MUTUAL_FUND', 'ETF'].includes(a.assetClass));
    else if (filter.goal === 'TAX') list = list.filter((a) => a.category === 'ELSS');
    else if (filter.goal === 'GOLD') list = list.filter((a) => /gold|sgb/i.test(`${a.category} ${a.instrumentType}`));

    const q = (filter.query || '').toLowerCase().trim();
    if (q) {
      const f = parsed?.filters || {};
      if (f.capTier) list = list.filter((a) => a.capTier === f.capTier);
      if (f.minRoce) list = list.filter((a) => (a.rocePct || 0) >= f.minRoce);
      if (f.maxDe !== null && f.maxDe !== undefined) list = list.filter((a) => (a.debtToEquity ?? 9) <= f.maxDe);
      if (f.belowPe5y) list = list.filter((a) => a.pe && a.pe5yMedian && a.pe < a.pe5yMedian);
      if (!f.capTier && !f.minRoce && f.maxDe === null && !f.belowPe5y) {
        list = list.filter((a) => `${a.name} ${a.symbol} ${a.category || ''} ${a.instrumentType || ''}`.toLowerCase().includes(q));
      }
    }
  }
  list.sort((a, b) => scores.get(b.id).total - scores.get(a.id).total);

  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>What Do You Want Your Money To Do?</span></div>
      <div class="chips">${goals.map(([k, l]) => `<button class="chip ${filter.goal === k ? 'active' : ''}" data-goal="${k}">${l}</button>`).join('')}</div>
      <div class="row mt-12">
        <input id="qBox" placeholder='Ask: "₹20,000/month SIP for 10 years" or "low debt large cap"' value="${esc(filter.query)}" style="flex:1; min-width:200px;" />
        <button class="btn btn-primary" id="qGo">Go</button>
        ${filter.query ? '<button class="btn" id="qClr">Clear</button>' : ''}
      </div>
      <div class="chips mt-8">
        ${[['ALL', 'Everything'], ['STOCK', 'Shares'], ['MUTUAL_FUND', 'Mutual Funds'], ['ETF', 'ETFs'], ['GOVT_BOND', 'Govt Bonds']].map(([k, l]) => `<button class="chip ${filter.assetClass === k ? 'active' : ''}" data-cls="${k}">${l}</button>`).join('')}
      </div>
    </div>
    ${sipBox}
    <div class="card">
      <div class="card-title"><span>${list.length} Options (Tap For Plain-English Details)</span></div>
      ${list.length === 0 ? '<div class="muted">Nothing matched — tap "All Goals" or clear search.</div>' : list.map((a) => {
        const s = scores.get(a.id);
        const tag = friendlyTag(s.actionTag);
        return `
          <div class="list-item" data-open-asset="${esc(a.id)}">
            <div style="min-width:0;">
              <div class="bold">${esc(a.name)}</div>
              <div class="metric-help">${esc(explainAssetSimple(a, s, bundle.macro, state.profile.marginalTaxSlabPct))}</div>
              <div class="row mt-8" style="gap:5px;">
                <span class="badge ${tag.cls}">${esc(tag.label)}</span>
                <span class="badge badge-muted num">${a.assetClass === 'GOVT_BOND' ? `Pays ${a.ytmPct.toFixed(2)}%/yr` : formatINR(getAssetPrice(a), a.assetClass === 'MUTUAL_FUND' ? 2 : 0)}</span>
                <span class="badge ${a.isDemo ? 'badge-demo' : 'badge-blue'}">${a.isDemo ? 'Sample' : 'Live/Ref'}</span>
              </div>
            </div>
            <div style="text-align:right;"><span class="score-pill ${scoreCls(s.total)}">${s.total}</span><div class="small muted mt-8">score</div></div>
          </div>`;
      }).join('')}
    </div>`;

  el.querySelectorAll('[data-goal]').forEach((b) => (b.onclick = () => { filter.goal = b.dataset.goal; renderDiscover(); }));
  el.querySelectorAll('[data-cls]').forEach((b) => (b.onclick = () => { filter.assetClass = b.dataset.cls; renderDiscover(); }));
  $('qGo').onclick = () => { filter.query = $('qBox').value.trim(); renderDiscover(); };
  $('qBox').onkeydown = (e) => { if (e.key === 'Enter') { filter.query = e.target.value.trim(); renderDiscover(); } };
  $('qClr')?.addEventListener('click', () => { filter.query = ''; renderDiscover(); });
  bindLinks(el);
}

// ======================= RESEARCH BRIEF POPUP =======================
function openBrief(assetId) {
  const a = bundle.assetMap.get(assetId);
  if (!a) return;
  const s = scores.get(a.id);
  const tag = friendlyTag(s.actionTag);
  const ai = bundle.aiBriefs[a.symbol] || null;
  const rows = explainMetricRows(a, bundle.macro, state.profile.marginalTaxSlabPct);
  const relNews = bundle.news
    .map((n, idx) => ({ n, idx }))
    .filter(({ n }) => n.symbol === a.symbol || n.title.toLowerCase().includes(a.symbol.toLowerCase()) || n.title.toLowerCase().includes(a.name.split(' ')[0].toLowerCase()))
    .slice(0, 3);
  const peers = bundle.allAssets.filter((x) => x.assetClass === a.assetClass && x.id !== a.id).slice(0, 3);

  openModal(`
    <div class="modal-head">
      <div>
        <div class="bold" style="font-size:1.1rem;">${esc(a.name)}</div>
        <div class="row mt-8" style="gap:6px;">
          <span class="badge ${tag.cls}">${esc(tag.label)}</span>
          <span class="badge ${a.isDemo ? 'badge-demo' : 'badge-blue'}">${esc(a.sourceName)} · ${esc(a.asOf)}</span>
        </div>
      </div>
      <div class="row"><span class="score-pill ${scoreCls(s.total)}" style="font-size:1.1rem;">${s.total}/100</span><button class="btn btn-icon" id="mClose">✕</button></div>
    </div>
    <div class="stack">
      <div class="alert-box alert-info">
        <strong>In Simple Words:</strong> ${esc(explainAssetSimple(a, s, bundle.macro, state.profile.marginalTaxSlabPct))}
        <div class="metric-help">${esc(tag.hint)}</div>
      </div>
      ${ai ? `
        <div class="alert-box">
          <div class="between"><strong>AI Summary (${esc(ai.modelUsed || 'gemini-helium')})</strong><span class="badge badge-blue">${esc(ai.sentimentLabel)}</span></div>
          <div class="small mt-8"><strong>✅ Good Signs:</strong> ${(ai.bullCase || []).map(esc).join(' · ')}</div>
          <div class="small mt-8"><strong>⚠️ Risks:</strong> ${(ai.bearCase || []).map(esc).join(' · ')}</div>
          <div class="metric-help">${esc(ai.macroSynthesis || '')}</div>
        </div>` : `
        <div class="alert-box" style="background:var(--surface-2);">
          <strong>Watchouts Found by Rules:</strong>
          <div class="small mt-8">${s.redFlags.length ? s.redFlags.map((r) => `• ${esc(r.text)}`).join('<br/>') : 'No major warning flags in current data.'}</div>
        </div>`}
      <div class="card" style="padding:12px;">
        <div class="bold small" style="margin-bottom:8px;">Key Numbers Explained</div>
        <div class="stack" style="gap:8px;">
          ${rows.map((r) => `<div style="border-bottom:1px solid var(--border); padding-bottom:7px;"><div class="between"><span class="small bold">${esc(r.label)}</span><span class="badge ${r.cls} num">${esc(r.val)} · ${esc(r.badge)}</span></div><div class="metric-help">${esc(r.help)}</div></div>`).join('')}
        </div>
      </div>
      ${relNews.length ? `
        <div class="card" style="padding:12px;">
          <div class="bold small" style="margin-bottom:6px;">Related News (Tap for Action Plan)</div>
          ${relNews.map(({ n, idx }) => `<div class="small" style="margin-bottom:6px; cursor:pointer; color:var(--accent);" data-open-news="${idx}">• ${esc(n.title)} →</div>`).join('')}
        </div>` : ''}
      <div class="alert-box">
        <div class="bold small">Compare With Similar Options</div>
        ${peers.map((p) => `<div class="between small mt-8"><span>${esc(p.name)}</span><span class="badge ${scoreCls(scores.get(p.id).total)} num">${scores.get(p.id).total}/100</span></div>`).join('')}
        <div class="metric-help mt-8"><strong>What changes this rating:</strong> ${s.triggers.map(esc).join(' ')}</div>
      </div>
      <div class="between">
        <button class="btn" id="btnSaveDiary">Save to Diary</button>
        <button class="btn btn-primary" id="btnBuyThis">+ Log I Bought This</button>
      </div>
    </div>`);

  $('mClose').onclick = closeModal;
  $('modalSheet').querySelectorAll('[data-open-news]').forEach((x) => (x.onclick = () => openNewsPlaybook(Number(x.dataset.openNews))));
  $('btnSaveDiary').onclick = () => {
    logJournalEntry(state, { entryType: 'SNAPSHOT', symbol: a.symbol, actionTag: tag.label, score: s.total, notes: `Saved ${a.name} (${s.total}/100)` });
    closeModal(); setTab('learn');
  };
  $('btnBuyThis').onclick = () => openAddTxnModal(a.id);
}

// ======================= 3. MY MONEY =======================
function openAddTxnModal(preId = null) {
  openModal(`
    <div class="modal-head"><div class="bold">Add Entry (Stays on Your Phone)</div><button class="btn btn-icon" id="mClose">✕</button></div>
    <div class="stack">
      <div class="field"><label>Investment</label><select id="tA">${bundle.allAssets.map((a) => `<option value="${esc(a.id)}" ${a.id === preId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>
      <div class="grid-2">
        <div class="field"><label>Action</label><select id="tT"><option value="BUY">Bought Once</option><option value="SIP">Monthly SIP</option><option value="SELL">Sold</option><option value="DIVIDEND">Dividend</option></select></div>
        <div class="field"><label>Date</label><input id="tD" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field"><label>Quantity / Units</label><input id="tQ" type="number" step="any" placeholder="10" /></div>
        <div class="field"><label>Price per unit (₹)</label><input id="tP" type="number" step="any" value="${getAssetPrice(bundle.assetMap.get(preId) || bundle.allAssets[0])}" /></div>
      </div>
      <button class="btn btn-primary" id="tOk">Save Entry</button>
    </div>`);
  $('mClose').onclick = closeModal;
  $('tA').onchange = () => { $('tP').value = getAssetPrice(bundle.assetMap.get($('tA').value)); };
  $('tOk').onclick = () => {
    const qty = +$('tQ').value, price = +$('tP').value;
    if (!(qty > 0)) return alert('Enter a quantity above 0.');
    state.transactions.push({ id: `tx_${Date.now()}`, assetId: $('tA').value, type: $('tT').value, date: $('tD').value, qty, price, fees: 0 });
    saveState(state); closeModal(); setTab('money');
  };
}

function renderMoney() {
  const el = $('view-money');
  const snap = getSnap();
  const target = recommendAllocation(state.profile);
  const drifts = getDrifts(snap, target);
  const eqMfs = bundle.mutualFunds.filter((m) => m.constituents.length > 0);
  const fA = bundle.assetMap.get(overlapSel.a) || eqMfs[0];
  const fB = bundle.assetMap.get(overlapSel.b) || eqMfs[1];
  const overlap = calcFundOverlap(fA, fB);
  const rebal = ['coreEquity', 'satelliteEquity', 'debtBonds', 'goldHedge'].map((k) => {
    const cur = snap.bucketVal[k];
    return { label: BUCKET_LABELS[k], curPct: snap.current > 0 ? (cur / snap.current) * 100 : 0, tgtPct: target[k], gap: (snap.current * target[k]) / 100 - cur };
  });
  const topNeed = rebal.filter((r) => r.gap > 0).sort((x, y) => y.gap - x.gap)[0];

  el.innerHTML = `
    <div class="card between">
      <div><div class="bold" style="font-size:1.05rem;">My Money &amp; Health Check</div><div class="metric-help">Private to your phone browser — never uploaded to GitHub.</div></div>
      <div class="row">
        <button class="btn btn-primary btn-sm" id="addT">+ Add Entry</button>
        <label class="btn btn-sm" style="cursor:pointer;">CSV<input id="csvIn" type="file" accept=".csv" hidden /></label>
        <button class="btn btn-sm" id="ldDemo">Sample Data</button>
        <button class="btn btn-danger btn-sm" id="clrT">Reset</button>
      </div>
    </div>
    <div class="grid-4">
      <div class="card"><div class="kpi-label">Money Put In</div><div class="kpi-val num">${formatCompactINR(snap.invested)}</div><div class="metric-help">Total cost paid</div></div>
      <div class="card"><div class="kpi-label">Worth Today</div><div class="kpi-val num">${formatCompactINR(snap.current)}</div><div class="metric-help">At latest prices</div></div>
      <div class="card"><div class="kpi-label">Profit / Loss</div><div class="kpi-val num ${snap.unrealized >= 0 ? 'pos' : 'neg'}">${snap.unrealized >= 0 ? '+' : ''}${formatCompactINR(snap.unrealized)}</div><div class="metric-help">${snap.returnPct.toFixed(1)}% total</div></div>
      <div class="card"><div class="kpi-label">True Yearly Growth</div><div class="kpi-val num">${snap.portXirr !== null ? `${snap.portXirr.toFixed(1)}%` : '—'}</div><div class="metric-help">XIRR (fair for SIPs)</div></div>
    </div>
    <div class="grid-2">
      <div class="card">
        <div class="card-title"><span>Is Your Money Balanced?</span>${drifts.length ? '<span class="badge badge-amber">Adjust Gently</span>' : '<span class="badge badge-green">Balanced</span>'}</div>
        <div class="chart-box"><canvas id="chartBal"></canvas></div>
        <div class="alert-box alert-info mt-12"><strong>Next Move:</strong> ${topNeed && snap.current > 0 ? `Put your next ${formatINR(state.profile.monthlySipInr)} deposit into <strong>${esc(topNeed.label)}</strong> to rebalance without paying selling tax.` : 'Add holdings or tap Sample Data to see your plan.'}</div>
      </div>
      <div class="card">
        <div class="card-title"><span>Your Holdings (${snap.holdings.length})</span><span class="badge badge-muted">${TAX_YEAR}</span></div>
        ${snap.holdings.length === 0 ? '<div class="muted small">Empty right now — tap + Add Entry or Sample Data.</div>' : snap.holdings.map((h) => `
          <div class="list-item" data-open-asset="${esc(h.assetId)}">
            <div><div class="bold">${esc(h.asset.name)}</div><div class="metric-help num">${h.minDaysToLtcg ? `Wait ${h.minDaysToLtcg}d for lower tax!` : 'Long-term / slab tax'} · Est. tax ${formatINR(h.estExitTax)}</div></div>
            <div style="text-align:right;"><div class="bold num">${formatCompactINR(h.currentValue)}</div><div class="small num ${h.unrealizedPnl >= 0 ? 'pos' : 'neg'}">${h.returnPct >= 0 ? '+' : ''}${h.returnPct.toFixed(1)}%</div></div>
          </div>`).join('')}
      </div>
    </div>
    <div class="card">
      <div class="card-title"><span>Are Two Funds Buying The Same Shares?</span><span class="badge ${overlap.overlapPct > 30 ? 'badge-red' : 'badge-green'} num">${overlap.overlapPct}% Same</span></div>
      <div class="grid-2" style="gap:8px;">
        <select id="ovA">${eqMfs.map((m) => `<option value="${m.id}" ${m.id === fA.id ? 'selected' : ''}>${esc(m.name.split('—')[0].trim())}</option>`).join('')}</select>
        <select id="ovB">${eqMfs.map((m) => `<option value="${m.id}" ${m.id === fB.id ? 'selected' : ''}>${esc(m.name.split('—')[0].trim())}</option>`).join('')}</select>
      </div>
      <div class="metric-help mt-8">${overlap.overlapPct > 30 ? 'High overlap! You are doubling up on the same top companies.' : 'Low-to-moderate overlap — these complement each other decently.'}</div>
      <div class="row mt-8" style="gap:6px;">${overlap.shared.map((x) => `<span class="badge badge-muted">${esc(x.name)} (${x.common}%)</span>`).join('')}</div>
    </div>
    <div class="card">
      <div class="card-title"><span>Simple Planning Calculators</span></div>
      <div class="chips">${[['sip', 'Monthly SIP'], ['goal', 'Goal Savings'], ['stress', 'Crash What-If'], ['ladder', 'Safe Bond Ladder'], ['swp', 'Monthly Income']].map(([k, l]) => `<button class="chip ${activeCalc === k ? 'active' : ''}" data-calc="${k}">${l}</button>`).join('')}</div>
      <div id="calcBody" class="mt-12"></div>
    </div>`;

  drawChart('bal', 'chartBal', {
    type: 'bar',
    data: {
      labels: ['Big Cos', 'Growth', 'Govt/Debt', 'Gold'],
      datasets: [
        { label: 'You Have %', data: rebal.map((r) => Number(r.curPct.toFixed(1))), backgroundColor: '#0f766e', borderRadius: 6 },
        { label: 'Ideal %', data: rebal.map((r) => r.tgtPct), backgroundColor: '#94a3b8', borderRadius: 6 }
      ]
    }
  });
  renderInlineCalc(snap);
  $('addT').onclick = () => openAddTxnModal();
  $('ldDemo').onclick = () => { state.transactions = structuredClone(bundle.demoTransactions); saveState(state); renderMoney(); };
  $('clrT').onclick = () => { if (confirm('Clear all entries?')) { state.transactions = []; saveState(state); renderMoney(); } };
  $('ovA').onchange = () => { overlapSel.a = $('ovA').value; renderMoney(); };
  $('ovB').onchange = () => { overlapSel.b = $('ovB').value; renderMoney(); };
  $('csvIn').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const { imported, skipped } = parseCsvTransactions(await f.text(), bundle.allAssets);
    if (imported.length) { state.transactions.push(...imported); saveState(state); }
    alert(`Added ${imported.length} (${skipped.length} skipped).`); renderMoney();
  };
  el.querySelectorAll('[data-calc]').forEach((b) => (b.onclick = () => { activeCalc = b.dataset.calc; renderInlineCalc(snap); el.querySelectorAll('[data-calc]').forEach((x) => x.classList.toggle('active', x.dataset.calc === activeCalc)); }));
  bindLinks(el);
}

function renderInlineCalc(snap) {
  const box = $('calcBody');
  if (!box) return;
  if (activeCalc === 'sip') {
    box.innerHTML = `<div class="grid-3"><div class="field"><label>Monthly (₹)</label><input id="cM" type="number" value="${state.profile.monthlySipInr}" /></div><div class="field"><label>Years</label><input id="cY" type="number" value="10" /></div><div class="field"><label>Assumed Growth %</label><input id="cR" type="number" step="0.5" value="11" /></div></div><div id="cOut" class="grid-3 mt-12"></div><div class="metric-help mt-8">Estimate only — real returns fluctuate every year.</div>`;
    const run = () => {
      const r = calcSipProjection({ monthly: +$('cM').value, years: Math.max(1, +$('cY').value), annualReturnPct: +$('cR').value, stepUpPct: 0 });
      $('cOut').innerHTML = `<div class="alert-box"><div class="kpi-label">You Put In</div><div class="bold num">${formatCompactINR(r.invested)}</div></div><div class="alert-box"><div class="kpi-label">Est. Profit</div><div class="bold num pos">${formatCompactINR(r.gain)}</div></div><div class="alert-box alert-info"><div class="kpi-label">Est. Total</div><div class="bold num">${formatCompactINR(r.value)}</div></div>`;
    };
    ['cM', 'cY', 'cR'].forEach((id) => $(id).addEventListener('input', run)); run();
  } else if (activeCalc === 'goal') {
    box.innerHTML = `<div class="grid-3"><div class="field"><label>Cost Today (₹)</label><input id="gT" type="number" value="2500000" /></div><div class="field"><label>Years Away</label><input id="gY" type="number" value="8" /></div><div class="field"><label>Saved Already (₹)</label><input id="gC" type="number" value="200000" /></div></div><div id="gOut" class="alert-box alert-info mt-12"></div>`;
    const run = () => {
      const r = calcGoalPlan({ targetInr: +$('gT').value, years: Math.max(1, +$('gY').value), currentInr: +$('gC').value, inflationPct: 6, annualReturnPct: 11 });
      $('gOut').innerHTML = `With 6%/yr price rise, goal may cost <strong class="num">${formatCompactINR(r.futureTarget)}</strong>. Rough saving needed: <strong class="num">${formatINR(r.reqMonthlySip)}/mo</strong> (estimate, not guaranteed).`;
    };
    ['gT', 'gY', 'gC'].forEach((id) => $(id).addEventListener('input', run)); run();
  } else if (activeCalc === 'stress') {
    const useB = snap.current > 0 ? snap.bucketVal : { coreEquity: 450000, satelliteEquity: 150000, debtBonds: 300000, goldHedge: 100000 };
    const sc = runStressTest(useB, snap.avgBondDuration);
    box.innerHTML = `<div class="stack" style="gap:8px;">${sc.map((x) => `<div class="alert-box between"><div><div class="bold small">${esc(x.name)}</div><div class="metric-help">${esc(x.note)}</div></div><strong class="num ${x.impactInr >= 0 ? 'pos' : 'neg'}">${x.impactInr >= 0 ? '+' : ''}${formatCompactINR(x.impactInr)} (${x.impactPct}%)</strong></div>`).join('')}</div>`;
  } else if (activeCalc === 'ladder') {
    const bds = bundle.bonds.filter((b) => ['T_BILL', 'G_SEC', 'FRSB'].includes(b.instrumentType)).slice(0, 4);
    box.innerHTML = `<div class="stack" style="gap:6px;">${bds.map((b) => {
      const ty = calcPostTaxBondYield(b, state.profile.marginalTaxSlabPct, bundle.macro.indiaCpiYoyPct);
      return `<div class="alert-box between"><div><div class="bold small">${esc(b.name)}</div><div class="metric-help">Ends: ${esc(b.maturityDate)} · Govt-backed</div></div><strong class="num pos">${ty.postTaxYieldPct.toFixed(2)}% after tax</strong></div>`;
    }).join('')}</div><div class="metric-help mt-8">Spreading cash across dates gives regular cash back without selling early.</div>`;
  } else {
    box.innerHTML = `<div class="grid-3"><div class="field"><label>Total Savings (₹)</label><input id="wC" type="number" value="10000000" /></div><div class="field"><label>Monthly Need (₹)</label><input id="wM" type="number" value="50000" /></div><div class="field"><label>Assumed Growth %</label><input id="wR" type="number" step="0.5" value="8" /></div></div><div id="wOut" class="alert-box mt-12"></div>`;
    const run = () => {
      const r = calcSwp({ corpus: +$('wC').value, monthlyWithdrawal: +$('wM').value, annualReturnPct: +$('wR').value, years: 20 });
      $('wOut').innerHTML = r.exhaustedMonth ? `⚠️ Savings could run out in <strong>${(r.exhaustedMonth / 12).toFixed(1)} years</strong>.` : `✅ Lasts 20 yrs with ~<strong class="num">${formatCompactINR(r.endingCorpus)}</strong> left (estimate).`;
    };
    ['wC', 'wM', 'wR'].forEach((id) => $(id).addEventListener('input', run)); run();
  }
}

// ======================= 4. NEWS & LEARN =======================
function renderLearn() {
  const el = $('view-learn');
  const gHits = GLOSSARY.filter(([t, d]) => `${t} ${d}`.toLowerCase().includes(glossaryQuery.toLowerCase()));
  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>News → What To Do Responsibly</span><span class="badge badge-muted">Tap any story</span></div>
      ${bundle.news.map((n, i) => newsRowHtml(n, i)).join('')}
    </div>
    <div class="grid-2">
      <div class="card">
        <div class="card-title"><span>Plain-English Money Dictionary</span></div>
        <input id="glSearch" placeholder="Search term (e.g. P/E, SIP, Bond, Tax)..." value="${esc(glossaryQuery)}" />
        <div class="stack mt-12" style="gap:8px; max-height:340px; overflow-y:auto;">
          ${gHits.map(([t, d]) => `<div class="alert-box" style="padding:10px;"><div class="bold small">${esc(t)}</div><div class="metric-help">${esc(d)}</div></div>`).join('')}
        </div>
      </div>
      <div class="card">
        <div class="card-title"><span>Your Decision Diary</span></div>
        <div class="row" style="gap:6px;">
          <input id="dSym" placeholder="Name" style="width:110px; flex:0 0 auto;" />
          <input id="dNote" placeholder="Why did you buy/wait?" style="flex:1;" />
          <button class="btn btn-primary btn-sm" id="dAdd">Save</button>
        </div>
        <div class="mt-12">
          ${state.journal.slice(0, 6).map((j) => `<div class="list-item" style="cursor:default;"><div><div class="bold small">${esc(j.symbol)} · ${esc(j.actionTag || j.entryType)}</div><div class="metric-help">${esc(j.notes)}</div></div><span class="small muted num">${esc(j.timestamp.slice(0, 10))}</span></div>`).join('') || '<div class="muted small">Save plans or buy notes here to review your thinking later.</div>'}
        </div>
      </div>
    </div>`;

  $('glSearch').oninput = (e) => { glossaryQuery = e.target.value; renderLearn(); const inp = $('glSearch'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); };
  $('dAdd').onclick = () => {
    const note = $('dNote').value.trim(); if (!note) return;
    logJournalEntry(state, { entryType: 'NOTE', symbol: $('dSym').value.trim() || 'GENERAL', notes: note });
    renderLearn();
  };
  bindLinks(el);
}

function openNewsPlaybook(index) {
  const n = bundle.news[index];
  if (!n) return;
  const pb = buildNewsPlaybook(n, bundle.newsInsights, bundle.allAssets);
  const am = NEWS_ACTION_META[pb.actionType] || NEWS_ACTION_META.STAY_CALM;
  const hm = HORIZON_META[pb.horizonImpact] || HORIZON_META.SHORT_TERM_NOISE;
  const alloc = recommendAllocation(state.profile);
  const linked = (pb.linkedSymbols || []).map((sym) => bundle.allAssets.find((a) => a.symbol === sym)).filter(Boolean);

  openModal(`
    <div class="modal-head">
      <div>
        <div class="bold" style="font-size:1.02rem;">${esc(n.title)}</div>
        <div class="row mt-8" style="gap:6px;">
          <span class="badge ${am.cls}">${esc(am.label)}</span>
          <span class="badge ${hm.cls}">${esc(hm.label)}</span>
          <span class="badge badge-muted">${pb.isAi ? 'Gemini Helium Plan' : 'Rule-Based Guide'}</span>
        </div>
      </div>
      <button class="btn btn-icon" id="mClose">✕</button>
    </div>
    <div class="stack">
      ${alloc.emergencyWarning ? `<div class="alert-box alert-danger small"><strong>Safety First:</strong> Your emergency cash is under 6 months (${alloc.emergencyMonths.toFixed(1)} mo). Handle safety cash before reacting to headlines.</div>` : ''}
      <div class="alert-box alert-info">
        <strong>Why This Matters:</strong> ${esc(pb.whyItMatters)}
        ${n.url ? `<div class="mt-8 small"><a href="${esc(n.url)}" target="_blank" rel="noopener" style="color:var(--accent);">Read original article (${esc(n.sourceName)}) ↗</a></div>` : ''}
      </div>
      <div class="card" style="padding:12px;">
        <div class="bold small" style="margin-bottom:6px;">✅ Responsible Steps To Consider</div>
        <div class="stack small" style="gap:6px;">${(pb.suggestedSteps || []).map((st, idx) => `<div><strong>${idx + 1}.</strong> ${esc(st)}</div>`).join('')}</div>
      </div>
      <div class="alert-box alert-warn small"><strong>⚠️ Trap To Avoid:</strong> ${esc(pb.trapToAvoid)}</div>
      <div class="alert-box small"><strong>🙈 When To Ignore This:</strong> ${esc(pb.whoShouldIgnore)}</div>
      ${linked.length ? `<div><div class="bold small" style="margin-bottom:6px;">Check Related Options</div><div class="row" style="gap:6px;">${linked.map((a) => `<button class="btn btn-sm" data-jump-asset="${esc(a.id)}">${esc(a.name.split('—')[0].trim())} →</button>`).join('')}</div></div>` : ''}
      <div class="between"><span class="small muted">Educational only · no guaranteed returns</span><button class="btn btn-primary btn-sm" id="btnLogNews">Save Plan to Diary</button></div>
    </div>`);

  $('mClose').onclick = closeModal;
  $('modalSheet').querySelectorAll('[data-jump-asset]').forEach((b) => (b.onclick = () => openBrief(b.dataset.jumpAsset)));
  $('btnLogNews').onclick = () => {
    logJournalEntry(state, { entryType: 'NEWS_PLAN', symbol: (pb.linkedSymbols || [])[0] || 'MACRO', actionTag: am.label, notes: `${n.title.slice(0, 70)} — ${pb.whyItMatters}` });
    closeModal(); renderLearn();
  };
}

// ======================= 5. PROFILE & BACKUP =======================
function renderProfile() {
  const el = $('view-profile');
  const p = state.profile;
  const al = recommendAllocation(p);
  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>Tell Us About You (Simple Setup)</span><span class="badge badge-blue">${TAX_YEAR}</span></div>
      <div class="grid-3">
        <div class="field"><label>Your Age</label><input id="pAge" type="number" value="${p.age}" /></div>
        <div class="field"><label>Monthly Spending (₹)</label><input id="pExp" type="number" value="${p.monthlyExpensesInr}" /></div>
        <div class="field"><label>Safe Emergency Cash (₹)</label><input id="pEf" type="number" value="${p.emergencyFundInr}" /></div>
        <div class="field"><label>Monthly Amount to Invest (₹)</label><input id="pSip" type="number" value="${p.monthlySipInr}" /></div>
        <div class="field"><label>How Long Can You Wait? (Yrs)</label><input id="pHor" type="number" value="${p.horizonYears}" /></div>
        <div class="field"><label>Your Income Tax Slab</label><select id="pSlab">${getNewRegimeSlabs().map((s) => `<option value="${s.value}" ${+p.marginalTaxSlabPct === s.value ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></div>
        <div class="field"><label>Comfort With Ups &amp; Downs</label><select id="pRisk"><option value="CONSERVATIVE" ${p.riskProfile === 'CONSERVATIVE' ? 'selected' : ''}>Low — Prefer Safety</option><option value="MODERATE" ${p.riskProfile === 'MODERATE' ? 'selected' : ''}>Medium — Balanced</option><option value="AGGRESSIVE" ${p.riskProfile === 'AGGRESSIVE' ? 'selected' : ''}>High — Long-Term Growth</option></select></div>
      </div>
      <div class="alert-box ${al.emergencyWarning ? 'alert-danger' : 'alert-ok'} mt-12">${esc(al.rationale)}</div>
      <div class="row between mt-12">
        <button class="btn btn-primary" id="pSave">Save &amp; Update Suggestions</button>
        <div class="row">
          <button class="btn btn-sm" id="btnExp">Backup JSON</button>
          <label class="btn btn-sm" style="cursor:pointer;">Restore<input id="btnImp" type="file" accept=".json" hidden /></label>
        </div>
      </div>
    </div>`;
  $('pSave').onclick = () => {
    state.profile = { ...state.profile, age: +$('pAge').value || 30, monthlyExpensesInr: +$('pExp').value || 0, emergencyFundInr: +$('pEf').value || 0, monthlySipInr: +$('pSip').value || 0, horizonYears: +$('pHor').value || 10, marginalTaxSlabPct: +$('pSlab').value, riskProfile: $('pRisk').value };
    saveState(state); renderProfile(); alert('Saved! All suggestions and tax numbers updated.');
  };
  $('btnExp').onclick = () => exportBackupJson(state);
  $('btnImp').onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try { state = { ...state, ...JSON.parse(await f.text()) }; saveState(state); alert('Backup restored!'); setTab('today'); } catch { alert('Invalid JSON file.'); }
  };
}

// ======================= BOOT =======================
async function init() {
  document.documentElement.setAttribute('data-theme', state.theme || 'light');
  $('themeToggle').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  $('themeToggle').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    $('themeToggle').textContent = state.theme === 'dark' ? '☀️' : '🌙';
    saveState(state); render();
  };
  document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  $('modalBackdrop').onclick = (e) => { if (e.target.id === 'modalBackdrop') closeModal(); };
  try {
    bundle = await loadMarketBundle();
    $('modeBadge').textContent = bundle.meta.hasLiveOverlay ? 'LIVE+REF' : 'DEMO';
    $('modeBadge').className = `badge ${bundle.meta.hasLiveOverlay ? 'badge-green' : 'badge-demo'}`;
    $('freshnessTop').textContent = bundle.macro.asOfDate;
    render();
  } catch (err) {
    $('view-today').innerHTML = `<div class="alert-box alert-danger"><strong>Startup Error:</strong> ${esc(err.message)}</div>`;
  }
}
init();
