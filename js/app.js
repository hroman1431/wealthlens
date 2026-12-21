// WealthLens — Main Application Controller (Pure ES Module, Zero Build Tools)
import { loadMarketBundle } from './data.js';
import {
  TAX_YEAR, TAX_RULES, getNewRegimeSlabs, calcPostTaxBondYield, computeHoldingsFifo
} from './tax.js';
import {
  formatINR, formatCompactINR, xirr, getAssetPrice, getAssetBucket,
  recommendAllocation, scoreAsset, calcFundOverlap, calcSipProjection,
  calcGoalPlan, calcSwp, runStressTest, parseNaturalQuery
} from './quant.js';
import {
  loadState, saveState, exportBackupJson, parseCsvTransactions, logJournalEntry
} from './storage.js';

const BUCKET_LABELS = {
  coreEquity: 'Core Equity',
  satelliteEquity: 'Satellite Equity',
  debtBonds: 'Debt / Govt Bonds',
  goldHedge: 'Gold / Hedge'
};

const TAG_META = {
  RESEARCH_ACCUMULATE: { label: 'Research / Accumulate', cls: 'badge-green' },
  SIP_CANDIDATE: { label: 'SIP Candidate', cls: 'badge-green' },
  HOLD: { label: 'Hold', cls: 'badge-blue' },
  WATCHLIST: { label: 'Watchlist', cls: 'badge-amber' },
  AVOID_HIGH_RISK: { label: 'Avoid / High Risk', cls: 'badge-red' }
};

let bundle = null;
let state = loadState();
let scores = new Map();
let activeTab = 'dashboard';
let activeCalc = 'sip';
let screenState = { assetClass: 'ALL', horizon: 'ALL', preset: 'ALL', query: '' };
let overlapSel = { a: 'mf_ppfas', b: 'mf_uti_n50' };
const charts = new Map();

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const $ = (id) => document.getElementById(id);

function scoreCls(val) {
  if (val >= 75) return 'badge-green';
  if (val >= 60) return 'badge-blue';
  if (val >= 48) return 'badge-amber';
  return 'badge-red';
}

function destroyChart(key) {
  if (charts.has(key)) {
    charts.get(key).destroy();
    charts.delete(key);
  }
}

function renderChart(key, canvasId, config) {
  destroyChart(key);
  const el = $(canvasId);
  if (!el || typeof window.Chart === 'undefined') return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const txt = dark ? '#cbd5e1' : '#475569';
  const grid = dark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.07)';
  config.options = config.options || {};
  config.options.responsive = true;
  config.options.maintainAspectRatio = false;
  config.options.plugins = config.options.plugins || {};
  config.options.plugins.legend = {
    ...(config.options.plugins.legend || {}),
    labels: { color: txt, boxWidth: 11, font: { size: 11 } }
  };
  if (config.type !== 'doughnut' && config.type !== 'pie') {
    config.options.scales = config.options.scales || {
      x: { ticks: { color: txt, font: { size: 10 } }, grid: { color: grid } },
      y: { ticks: { color: txt, font: { size: 10 } }, grid: { color: grid } }
    };
  }
  charts.set(key, new window.Chart(el, config));
}

function recomputeScores() {
  scores.clear();
  for (const a of bundle.allAssets) {
    scores.set(a.id, scoreAsset(a, bundle.macro, state.profile));
  }
}

function getPortfolioSnapshot() {
  const today = new Date().toISOString().slice(0, 10);
  const res = computeHoldingsFifo(state.transactions, bundle.assetMap, today, state.profile.marginalTaxSlabPct);
  const invested = res.holdings.reduce((s, h) => s + h.invested, 0);
  const current = res.holdings.reduce((s, h) => s + h.currentValue, 0);
  const unrealized = current - invested;
  const bucketVal = { coreEquity: 0, satelliteEquity: 0, debtBonds: 0, goldHedge: 0 };
  let weightedDur = 0, durWeight = 0;

  for (const h of res.holdings) {
    bucketVal[getAssetBucket(h.asset)] += h.currentValue;
    if (h.asset.assetClass === 'GOVT_BOND' && h.asset.instrumentType !== 'SGB') {
      weightedDur += h.currentValue * Number(h.asset.modifiedDuration || 0);
      durWeight += h.currentValue;
    }
  }

  const cfs = state.transactions
    .filter((t) => ['BUY', 'SIP', 'SELL', 'DIVIDEND', 'COUPON'].includes(t.type))
    .map((t) => ({
      date: t.date,
      amount: t.type === 'BUY' || t.type === 'SIP'
        ? -(Number(t.qty) * Number(t.price) + Number(t.fees || 0))
        : Number(t.qty || 1) * Number(t.price) - Number(t.fees || 0)
    }));
  if (current > 0) cfs.push({ date: today, amount: current });
  const portXirr = cfs.length >= 2 && current > 0 ? xirr(cfs) : null;

  return {
    ...res,
    invested,
    current,
    unrealized,
    returnPct: invested > 0 ? (unrealized / invested) * 100 : 0,
    portXirr,
    bucketVal,
    avgBondDuration: durWeight > 0 ? weightedDur / durWeight : 3.2
  };
}

function getDriftAlerts(snap, target) {
  if (snap.current <= 0) return [];
  const alerts = [];
  for (const k of ['coreEquity', 'satelliteEquity', 'debtBonds', 'goldHedge']) {
    const actualPct = (snap.bucketVal[k] / snap.current) * 100;
    const diff = actualPct - target[k];
    if (Math.abs(diff) >= 5) {
      alerts.push({ key: k, label: BUCKET_LABELS[k], actualPct, targetPct: target[k], diff });
    }
  }
  return alerts;
}

function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  state.theme = t;
  $('themeToggle').textContent = t === 'dark' ? '☀️' : '🌙';
  saveState(state);
}

function setTab(tab) {
  activeTab = tab;
  document.querySelectorAll('[id^="view-"]').forEach((el) => el.classList.add('hidden'));
  $(`view-${tab}`)?.classList.remove('hidden');
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  renderActiveTab();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function openModal(html) {
  $('modalSheet').innerHTML = html;
  $('modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  $('modalBackdrop').classList.add('hidden');
  $('modalSheet').innerHTML = '';
}

function renderActiveTab() {
  recomputeScores();
  if (activeTab === 'dashboard') renderDashboard();
  else if (activeTab === 'screener') renderScreener();
  else if (activeTab === 'portfolio') renderPortfolio();
  else if (activeTab === 'calculators') renderCalculators();
  else if (activeTab === 'alerts') renderAlerts();
  else if (activeTab === 'profile') renderProfile();
}

// ======================= 1. DASHBOARD =======================
function renderDashboard() {
  const el = $('view-dashboard');
  const snap = getPortfolioSnapshot();
  const target = recommendAllocation(state.profile);
  const drifts = getDriftAlerts(snap, target);
  const m = bundle.macro;

  const topIdeas = [...bundle.allAssets]
    .map((a) => ({ a, s: scores.get(a.id) }))
    .filter((x) => x.s.actionTag !== 'AVOID_HIGH_RISK')
    .sort((x, y) => y.s.total - x.s.total)
    .slice(0, 6);

  const efBanner = target.emergencyWarning
    ? `<div class="alert-box alert-danger">
        <strong>Emergency Fund Warning:</strong> Current buffer covers
        <strong class="num">${target.emergencyMonths.toFixed(1)} months</strong> of expenses (under 6 months).
        Prioritize <strong>T-Bills / Liquid Funds</strong> before adding risky equity exposure.
        <button class="btn btn-sm mt-8" data-go="profile">Update Profile</button>
      </div>`
    : '';

  const emptyCta = snap.holdings.length === 0
    ? `<div class="alert-box alert-info between">
        <span>No transactions yet — load realistic sample INR holdings to test XIRR, overlap &amp; tax-aware rebalancing.</span>
        <button class="btn btn-primary btn-sm" id="btnLoadDemo">Load Demo Portfolio</button>
      </div>`
    : '';

  el.innerHTML = `
    ${efBanner}
    ${emptyCta}
    <div class="grid-4">
      <div class="card">
        <div class="kpi-label">Current Value</div>
        <div class="kpi-val num">${formatCompactINR(snap.current)}</div>
        <div class="kpi-sub num">Invested: ${formatCompactINR(snap.invested)}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Unrealized P&amp;L</div>
        <div class="kpi-val num ${snap.unrealized >= 0 ? 'pos' : 'neg'}">${snap.unrealized >= 0 ? '+' : ''}${formatCompactINR(snap.unrealized)}</div>
        <div class="kpi-sub num">${snap.returnPct >= 0 ? '+' : ''}${snap.returnPct.toFixed(2)}% abs.</div>
      </div>
      <div class="card">
        <div class="kpi-label">Portfolio XIRR</div>
        <div class="kpi-val num">${snap.portXirr !== null ? `${snap.portXirr.toFixed(2)}%` : '—'}</div>
        <div class="kpi-sub">${state.profile.riskProfile} · ${state.profile.marginalTaxSlabPct}% slab</div>
      </div>
      <div class="card">
        <div class="kpi-label">Emergency Buffer</div>
        <div class="kpi-val num ${target.emergencyWarning ? 'neg' : 'pos'}">${target.emergencyMonths.toFixed(1)} mo</div>
        <div class="kpi-sub">Target: 6+ months</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-title">
          <span>Actual vs. Target Allocation</span>
          <span class="badge badge-muted">${state.profile.riskProfile}</span>
        </div>
        <div class="chart-box"><canvas id="chartAlloc"></canvas></div>
        <div class="muted small mt-8">${esc(target.rationale)}</div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>Indian Macro &amp; Market Pulse</span>
          <span class="badge badge-muted num">${esc(m.asOfDate)}</span>
        </div>
        <div class="grid-2" style="gap:8px;">
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">RBI Repo Rate</div><div class="bold num">${m.rbiRepoRatePct.toFixed(2)}%</div><div class="small muted">${esc(m.rbiStance)}</div></div>
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">India CPI (YoY)</div><div class="bold num ${m.indiaCpiYoyPct > 6 ? 'neg' : ''}">${m.indiaCpiYoyPct.toFixed(2)}%</div><div class="small muted">Tolerance: 2–6%</div></div>
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">10Y G-Sec Yield</div><div class="bold num">${m.india10yGsecYieldPct.toFixed(2)}%</div><div class="small muted">1Y FD ref: ${m.bankFd1yBenchmarkPct.toFixed(2)}%</div></div>
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">Nifty 50 / P/E</div><div class="bold num">${m.nifty50Level.toLocaleString('en-IN')}</div><div class="small muted">P/E: ${m.nifty50Pe}x</div></div>
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">Brent / USD-INR</div><div class="bold num">$${m.brentCrudeUsd} / ₹${m.usdInr}</div><div class="small muted">Macro watch</div></div>
          <div class="alert-box" style="padding:9px;"><div class="kpi-label">Gold (24K / g)</div><div class="bold num">${formatINR(m.goldInrPerGram)}</div><div class="small muted">Hedge proxy</div></div>
        </div>
        <div class="small muted mt-8">Source: ${esc(m.sourceName)}</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-title">
          <span>Top Ranked Research Ideas (0–100)</span>
          <button class="btn btn-sm" data-go="screener">Open Screener</button>
        </div>
        ${topIdeas.map(({ a, s }) => `
          <div class="list-item" data-open-asset="${esc(a.id)}">
            <div>
              <div class="bold">${esc(a.name)}</div>
              <div class="row mt-8" style="gap:5px;">
                <span class="badge badge-muted">${esc(a.assetClass.replace('_', ' '))}</span>
                <span class="badge ${TAG_META[s.actionTag].cls}">${TAG_META[s.actionTag].label}</span>
                ${a.isDemo ? '<span class="badge badge-demo">DEMO</span>' : '<span class="badge badge-blue">REF</span>'}
              </div>
            </div>
            <div style="text-align:right;">
              <span class="score-pill ${scoreCls(s.total)}">${s.total}</span>
              <div class="small muted num mt-8">${a.assetClass === 'GOVT_BOND' ? `YTM ${a.ytmPct.toFixed(2)}%` : formatINR(getAssetPrice(a), a.assetClass === 'MUTUAL_FUND' ? 2 : 0)}</div>
            </div>
          </div>
        `).join('')}
      </div>

      <div class="card">
        <div class="card-title">
          <span>Active Alerts &amp; Rebalancing Prompts</span>
          <button class="btn btn-sm" data-go="alerts">View All</button>
        </div>
        ${drifts.length > 0
          ? drifts.map((d) => `
              <div class="alert-box alert-warn" style="margin-bottom:8px;">
                <strong>Rebalance Drift: ${esc(d.label)}</strong> is
                <span class="num bold">${d.actualPct.toFixed(1)}%</span> vs target
                <span class="num bold">${d.targetPct}%</span> (${d.diff > 0 ? '+' : ''}${d.diff.toFixed(1)}%).
                Prioritize redirecting fresh SIPs before selling.
              </div>`).join('')
          : `<div class="alert-box alert-ok" style="margin-bottom:8px;">All asset classes are within ±5% target drift bands (or add holdings).</div>`
        }
        ${state.alerts.filter((x) => x.triggered).slice(0, 3).map((al) => `
          <div class="list-item" style="cursor:default;">
            <div><div class="bold small">${esc(al.symbol)}</div><div class="muted small">${esc(al.label)}</div></div>
            <span class="badge badge-amber">Active</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  $('btnLoadDemo')?.addEventListener('click', () => {
    state.transactions = structuredClone(bundle.demoTransactions);
    saveState(state);
    renderDashboard();
  });

  const keys = ['coreEquity', 'satelliteEquity', 'debtBonds', 'goldHedge'];
  const actuals = keys.map((k) => snap.current > 0 ? Number(((snap.bucketVal[k] / snap.current) * 100).toFixed(1)) : 0);
  const targets = keys.map((k) => target[k]);
  renderChart('alloc', 'chartAlloc', {
    type: 'bar',
    data: {
      labels: ['Core Eq', 'Satellite', 'Debt/Bonds', 'Gold'],
      datasets: [
        { label: 'Actual %', data: actuals, backgroundColor: '#0f766e', borderRadius: 6 },
        { label: 'Target %', data: targets, backgroundColor: '#94a3b8', borderRadius: 6 }
      ]
    }
  });
  bindDynamicActions(el);
}

// ======================= 2. SCREENER =======================
function renderScreener() {
  const el = $('view-screener');
  const presets = [
    ['ALL', 'All'],
    ['QUALITY', 'Quality Compounders'],
    ['VALUE_LC', 'Undervalued Large Caps'],
    ['SIP_MF', 'Consistent SIP Funds'],
    ['LOW_TE_ETF', 'Low Tracking-Error ETFs'],
    ['SAFE_BONDS', 'Safe G-Secs / T-Bills'],
    ['ELSS', 'Tax-Saver (ELSS)']
  ];

  const parsed = screenState.query ? parseNaturalQuery(screenState.query) : null;
  let sipPlanHtml = '';
  let list = [...bundle.allAssets];

  if (parsed?.mode === 'SIP_PLAN') {
    const alloc = recommendAllocation({ ...state.profile, riskProfile: parsed.risk, horizonYears: parsed.years });
    const rows = [
      ['Core Equity (Index / Flexi Cap MF)', alloc.coreEquity, Math.round((parsed.amount * alloc.coreEquity) / 100)],
      ['Satellite Equity (Mid Cap MF)', alloc.satelliteEquity, Math.round((parsed.amount * alloc.satelliteEquity) / 100)],
      ['Debt / Govt Bonds / T-Bills', alloc.debtBonds, Math.round((parsed.amount * alloc.debtBonds) / 100)],
      ['Gold / Hedge ETF', alloc.goldHedge, Math.round((parsed.amount * alloc.goldHedge) / 100)]
    ];
    sipPlanHtml = `
      <div class="alert-box alert-info">
        <strong>Suggested ${formatINR(parsed.amount)}/mo Split (${parsed.years}y · ${parsed.risk} Risk — Non-Guaranteed):</strong>
        <div class="stack mt-8" style="gap:5px;">
          ${rows.map(([lbl, pct, rs]) => `<div class="between small"><span>${lbl} (${pct}%)</span><strong class="num">${formatINR(rs)}/mo</strong></div>`).join('')}
        </div>
        <div class="small muted mt-8">${esc(alloc.rationale)}</div>
      </div>`;
  } else {
    const f = parsed?.filters || {};
    const clsFilter = screenState.assetClass !== 'ALL' ? screenState.assetClass : f.assetClass || 'ALL';
    if (clsFilter !== 'ALL') list = list.filter((a) => a.assetClass === clsFilter);

    const hFilter = screenState.horizon !== 'ALL' ? screenState.horizon : f.horizon;
    if (hFilter) list = list.filter((a) => a.horizon === hFilter);

    if (f.capTier) list = list.filter((a) => a.capTier === f.capTier);
    if (f.minRoce) list = list.filter((a) => (a.rocePct || 0) >= f.minRoce);
    if (f.maxDe !== null && f.maxDe !== undefined) list = list.filter((a) => (a.debtToEquity ?? 9) <= f.maxDe);
    if (f.belowPe5y) list = list.filter((a) => a.pe && a.pe5yMedian && a.pe < a.pe5yMedian);

    if (screenState.preset === 'QUALITY') list = list.filter((a) => a.assetClass === 'STOCK' && a.rocePct >= 18 && a.promoterPledgePct === 0);
    else if (screenState.preset === 'VALUE_LC') list = list.filter((a) => a.assetClass === 'STOCK' && a.capTier === 'LARGE' && a.pe <= a.pe5yMedian * 1.05);
    else if (screenState.preset === 'SIP_MF') list = list.filter((a) => a.assetClass === 'MUTUAL_FUND' && a.rolling3y >= 12 && a.sharpe >= 0.85);
    else if (screenState.preset === 'LOW_TE_ETF') list = list.filter((a) => a.assetClass === 'ETF' && a.trackingErrorPct <= 0.25);
    else if (screenState.preset === 'SAFE_BONDS') list = list.filter((a) => a.assetClass === 'GOVT_BOND' && ['G_SEC', 'T_BILL', 'SDL', 'FRSB'].includes(a.instrumentType));
    else if (screenState.preset === 'ELSS') list = list.filter((a) => a.category === 'ELSS');
  }

  list.sort((a, b) => scores.get(b.id).total - scores.get(a.id).total);

  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>Smart &amp; Natural-Language Screener</span><span class="badge badge-blue">Deterministic</span></div>
      <div class="row">
        <input id="nlInput" placeholder='Try: "large-cap ROCE above 18% low debt" or "₹25,000/month SIP for 10 years moderate risk"' value="${esc(screenState.query)}" style="flex:1; min-width:220px;" />
        <button class="btn btn-primary" id="nlRunBtn">Run</button>
        ${screenState.query ? '<button class="btn" id="nlClearBtn">Clear</button>' : ''}
      </div>
      <div class="chips mt-12">
        ${['ALL', 'STOCK', 'MUTUAL_FUND', 'ETF', 'GOVT_BOND'].map((c) => `
          <button class="chip ${screenState.assetClass === c ? 'active' : ''}" data-cls="${c}">${c === 'ALL' ? 'All Assets' : c.replace('_', ' ')}</button>
        `).join('')}
      </div>
      <div class="chips mt-8">
        ${[['ALL', 'Any Horizon'], ['SHORT', 'Short (<1y)'], ['MEDIUM', 'Medium (1–3y)'], ['LONG', 'Long (5+y)']].map(([h, l]) => `
          <button class="chip ${screenState.horizon === h ? 'active' : ''}" data-hor="${h}">${l}</button>
        `).join('')}
      </div>
      <div class="chips mt-8">
        ${presets.map(([p, l]) => `<button class="chip ${screenState.preset === p ? 'active' : ''}" data-pre="${p}">${l}</button>`).join('')}
      </div>
    </div>
    ${sipPlanHtml}
    <div class="card">
      <div class="card-title"><span>${list.length} Matches Ranked by Score (0–100)</span><span class="small muted">Tap row for Research Brief</span></div>
      ${list.length === 0 ? '<div class="muted">No instruments match those strict filters. Clear a filter or query.</div>' : list.map((a) => {
        const s = scores.get(a.id);
        const keyMetric =
          a.assetClass === 'STOCK' ? `P/E ${a.pe} · ROCE ${a.rocePct}% · ₹${a.priceInr}` :
          a.assetClass === 'MUTUAL_FUND' ? `NAV ₹${a.navInr} · 5Y Roll ${a.rolling5y}% · TER ${a.expenseRatioPct}%` :
          a.assetClass === 'ETF' ? `Mkt ₹${a.marketPriceInr} vs iNAV ₹${a.inavInr} · TE ${a.trackingErrorPct}%` :
          `YTM ${a.ytmPct.toFixed(2)}% · Post-tax ${calcPostTaxBondYield(a, state.profile.marginalTaxSlabPct, bundle.macro.indiaCpiYoyPct).postTaxYieldPct.toFixed(2)}%`;
        return `
          <div class="list-item" data-open-asset="${esc(a.id)}">
            <div style="min-width:0;">
              <div class="bold">${esc(a.name)}</div>
              <div class="muted small num">${esc(keyMetric)}</div>
              <div class="row mt-8" style="gap:5px;">
                <span class="badge badge-muted">${esc(a.category || a.instrumentType)}</span>
                <span class="badge badge-muted">${esc(a.horizon)}</span>
                <span class="badge ${TAG_META[s.actionTag].cls}">${TAG_META[s.actionTag].label}</span>
                ${s.redFlags.length ? `<span class="badge badge-amber">⚑ ${s.redFlags.length}</span>` : ''}
              </div>
            </div>
            <span class="score-pill ${scoreCls(s.total)}">${s.total}</span>
          </div>`;
      }).join('')}
    </div>
  `;

  $('nlRunBtn').onclick = () => { screenState.query = $('nlInput').value.trim(); renderScreener(); };
  $('nlInput').onkeydown = (e) => { if (e.key === 'Enter') { screenState.query = e.target.value.trim(); renderScreener(); } };
  $('nlClearBtn')?.addEventListener('click', () => { screenState.query = ''; renderScreener(); });
  el.querySelectorAll('[data-cls]').forEach((b) => (b.onclick = () => { screenState.assetClass = b.dataset.cls; renderScreener(); }));
  el.querySelectorAll('[data-hor]').forEach((b) => (b.onclick = () => { screenState.horizon = b.dataset.hor; renderScreener(); }));
  el.querySelectorAll('[data-pre]').forEach((b) => (b.onclick = () => { screenState.preset = b.dataset.pre; renderScreener(); }));
  bindDynamicActions(el);
}

// ======================= RESEARCH BRIEF MODAL =======================
function openResearchModal(assetId) {
  const a = bundle.assetMap.get(assetId);
  if (!a) return;
  const s = scores.get(a.id);
  const ai = bundle.aiBriefs[a.symbol] || null;
  const peers = bundle.allAssets
    .filter((x) => x.assetClass === a.assetClass && x.id !== a.id)
    .slice(0, 3);

  let metricsHtml = '';
  let peerRows = '';
  if (a.assetClass === 'STOCK') {
    const mos = (((a.intrinsicHigh - a.priceInr) / a.intrinsicHigh) * 100).toFixed(1);
    metricsHtml = `
      <div class="grid-3">
        <div class="alert-box"><div class="kpi-label">P/E vs 5Y Med</div><div class="bold num">${a.pe} vs ${a.pe5yMedian}</div></div>
        <div class="alert-box"><div class="kpi-label">ROE / ROCE</div><div class="bold num">${a.roePct}% / ${a.rocePct}%</div></div>
        <div class="alert-box"><div class="kpi-label">D/E · Pledge</div><div class="bold num">${a.debtToEquity} · ${a.promoterPledgePct}%</div></div>
        <div class="alert-box"><div class="kpi-label">50 / 200-DMA</div><div class="bold num">₹${a.sma50} / ₹${a.sma200}</div></div>
        <div class="alert-box"><div class="kpi-label">RSI(14) · MACD</div><div class="bold num">${a.rsi14} · ${a.macd}</div></div>
        <div class="alert-box"><div class="kpi-label">Intrinsic Band</div><div class="bold num">₹${a.intrinsicLow}–₹${a.intrinsicHigh} (${mos}%)</div></div>
      </div>`;
    peerRows = peers.map((p) => `<tr><td>${esc(p.symbol)}</td><td class="num">${p.pe}</td><td class="num">${p.rocePct}%</td><td class="num">${p.promoterPledgePct}%</td><td class="num bold">${scores.get(p.id).total}</td></tr>`).join('');
  } else if (a.assetClass === 'MUTUAL_FUND') {
    metricsHtml = `
      <div class="grid-3">
        <div class="alert-box"><div class="kpi-label">Plan / TER</div><div class="bold num">Direct-G · ${a.expenseRatioPct}%</div></div>
        <div class="alert-box"><div class="kpi-label">Rolling 3Y / 5Y</div><div class="bold num">${a.rolling3y}% / ${a.rolling5y}%</div></div>
        <div class="alert-box"><div class="kpi-label">Sharpe / Sortino</div><div class="bold num">${a.sharpe} / ${a.sortino}</div></div>
        <div class="alert-box"><div class="kpi-label">Alpha / Beta</div><div class="bold num">${a.alpha} / ${a.beta}</div></div>
        <div class="alert-box"><div class="kpi-label">Max Drawdown</div><div class="bold num neg">${a.maxDrawdownPct}%</div></div>
        <div class="alert-box"><div class="kpi-label">AUM · Mgr Tenure</div><div class="bold num">${formatCompactINR(a.aumCr * 1e7)} · ${a.managerTenureYrs}y</div></div>
      </div>`;
    peerRows = peers.map((p) => `<tr><td>${esc(p.name.slice(0, 22))}</td><td class="num">${p.rolling3y}%</td><td class="num">${p.expenseRatioPct}%</td><td class="num">${p.sharpe}</td><td class="num bold">${scores.get(p.id).total}</td></tr>`).join('');
  } else if (a.assetClass === 'ETF') {
    const prem = (((a.marketPriceInr - a.inavInr) / a.inavInr) * 100).toFixed(2);
    metricsHtml = `
      <div class="grid-3">
        <div class="alert-box"><div class="kpi-label">Market vs iNAV</div><div class="bold num">₹${a.marketPriceInr} / ₹${a.inavInr}</div></div>
        <div class="alert-box"><div class="kpi-label">Prem / Discount</div><div class="bold num ${Math.abs(prem) >= 1.5 ? 'neg' : ''}">${prem > 0 ? '+' : ''}${prem}%</div></div>
        <div class="alert-box"><div class="kpi-label">Tracking Error</div><div class="bold num">${a.trackingErrorPct}%</div></div>
        <div class="alert-box"><div class="kpi-label">Expense Ratio</div><div class="bold num">${a.expenseRatioPct}%</div></div>
        <div class="alert-box"><div class="kpi-label">Bid-Ask Spread</div><div class="bold num">${a.bidAskSpreadBps} bps</div></div>
        <div class="alert-box"><div class="kpi-label">Avg Daily Vol</div><div class="bold num">${formatCompactINR(a.avgDailyVolInr)}</div></div>
      </div>`;
    peerRows = peers.map((p) => `<tr><td>${esc(p.symbol)}</td><td class="num">${p.trackingErrorPct}%</td><td class="num">${p.expenseRatioPct}%</td><td class="num">${p.bidAskSpreadBps} bps</td><td class="num bold">${scores.get(p.id).total}</td></tr>`).join('');
  } else {
    const ty = calcPostTaxBondYield(a, state.profile.marginalTaxSlabPct, bundle.macro.indiaCpiYoyPct);
    metricsHtml = `
      <div class="grid-3">
        <div class="alert-box"><div class="kpi-label">YTM / Coupon</div><div class="bold num">${a.ytmPct.toFixed(2)}% / ${a.couponRatePct.toFixed(2)}%</div></div>
        <div class="alert-box"><div class="kpi-label">Post-Tax Yield</div><div class="bold num">${ty.postTaxYieldPct.toFixed(2)}%</div></div>
        <div class="alert-box"><div class="kpi-label">FD-Eq Pre-Tax</div><div class="bold num">${ty.fdEquivalentPreTaxPct.toFixed(2)}%</div></div>
        <div class="alert-box"><div class="kpi-label">Real Yield vs CPI</div><div class="bold num ${ty.realYieldPct < 0 ? 'neg' : 'pos'}">${ty.realYieldPct.toFixed(2)}%</div></div>
        <div class="alert-box"><div class="kpi-label">Mod. Duration</div><div class="bold num">${a.modifiedDuration} yrs</div></div>
        <div class="alert-box"><div class="kpi-label">Maturity / Assured</div><div class="bold num">${esc(a.maturityDate || 'Open')} · ${a.heldToMaturityAssured ? 'HTM Sovereign' : 'Market'}</div></div>
      </div>
      <div class="small muted mt-8">${esc(ty.taxNote)}</div>`;
    peerRows = peers.map((p) => `<tr><td>${esc(p.symbol)}</td><td class="num">${p.ytmPct.toFixed(2)}%</td><td class="num">${p.modifiedDuration}y</td><td class="num">${p.instrumentType}</td><td class="num bold">${scores.get(p.id).total}</td></tr>`).join('');
  }

  const peerHead = a.assetClass === 'STOCK' ? '<th>Peer</th><th>P/E</th><th>ROCE</th><th>Pledge</th><th>Score</th>'
    : a.assetClass === 'MUTUAL_FUND' ? '<th>Peer</th><th>3Y Roll</th><th>TER</th><th>Sharpe</th><th>Score</th>'
    : a.assetClass === 'ETF' ? '<th>Peer</th><th>TE</th><th>TER</th><th>Spread</th><th>Score</th>'
    : '<th>Peer</th><th>YTM</th><th>Dur.</th><th>Type</th><th>Score</th>';

  const fitMsg = state.profile.horizonYears < 3 && a.horizon === 'LONG'
    ? '⚠️ Mismatch: Long-horizon instrument vs your <3 yr goal horizon.'
    : `Aligned with ${state.profile.riskProfile} profile & ${state.profile.marginalTaxSlabPct}% slab (${TAX_YEAR}).`;

  const thesisHtml = ai
    ? `<div class="alert-box alert-info">
        <div class="between"><strong>AI Qualitative Brief (${esc(ai.modelUsed || 'gemini-helium')})</strong><span class="badge badge-blue">${esc(ai.sentimentLabel || 'NEUTRAL')}</span></div>
        <div class="small mt-8"><strong>Bull Case:</strong> ${(ai.bullCase || []).map(esc).join(' · ')}</div>
        <div class="small mt-8"><strong>Bear Case:</strong> ${(ai.bearCase || []).map(esc).join(' · ')}</div>
        <div class="small mt-8">${esc(ai.macroSynthesis || '')}</div>
      </div>`
    : `<div class="alert-box" style="background:var(--surface-2);">
        <strong>Deterministic Thesis Snapshot</strong> <span class="badge badge-muted">Run Batch 4 Action for Gemini Helium AI Brief</span>
        <div class="small mt-8"><strong>Bull / Strength:</strong> Top sub-score driver with transparent metric weights below.</div>
        <div class="small mt-8"><strong>Bear / Watch:</strong> ${s.redFlags.length ? s.redFlags.map((r) => esc(r.text)).join(' ') : 'No hard quantitative red flags triggered on current snapshot.'}</div>
      </div>`;

  openModal(`
    <div class="modal-head">
      <div>
        <div class="bold" style="font-size:1.1rem;">${esc(a.name)}</div>
        <div class="row mt-8" style="gap:6px;">
          <span class="badge badge-muted">${esc(a.symbol)}</span>
          <span class="badge ${TAG_META[s.actionTag].cls}">${TAG_META[s.actionTag].label}</span>
          <span class="badge ${a.isDemo ? 'badge-demo' : 'badge-blue'}">${esc(a.sourceName)} · ${esc(a.asOf)}</span>
        </div>
      </div>
      <div class="row">
        <span class="score-pill ${scoreCls(s.total)}" style="font-size:1.1rem;">${s.total}</span>
        <button class="btn btn-icon" id="modalCloseBtn">✕</button>
      </div>
    </div>

    <div class="stack">
      <div class="card" style="padding:12px;">
        <div class="kpi-label mb-2">Sub-Score Breakdown (0–100 Deterministic)</div>
        ${Object.entries(s.subScores).map(([lbl, v]) => `
          <div style="margin-top:7px;">
            <div class="between small"><span>${esc(lbl)}</span><strong class="num">${v}/100</strong></div>
            <div class="progress-track mt-8" style="margin-top:3px;"><div class="progress-fill" style="width:${v}%;"></div></div>
          </div>
        `).join('')}
      </div>

      ${metricsHtml}
      ${thesisHtml}

      <div class="alert-box">
        <div class="small"><strong>Profile Fit:</strong> ${esc(fitMsg)}</div>
        <div class="small mt-8"><strong>Exact Tag Triggers:</strong> ${s.triggers.map(esc).join(' · ')}</div>
      </div>

      ${peerRows ? `<div class="table-wrap"><table><thead><tr>${peerHead}</tr></thead><tbody>${peerRows}</tbody></table></div>` : ''}

      <div class="row between">
        <button class="btn" id="btnLogSnap">Save to Audit Journal</button>
        <button class="btn btn-primary" id="btnAddTxnAsset">+ Log Transaction</button>
      </div>
    </div>
  `);

  $('modalCloseBtn').onclick = closeModal;
  $('btnLogSnap').onclick = () => {
    logJournalEntry(state, {
      entryType: 'AI_SNAPSHOT',
      symbol: a.symbol,
      name: a.name,
      score: s.total,
      actionTag: s.actionTag,
      modelUsed: ai?.modelUsed || 'deterministic-v1',
      notes: `Snapshot saved (${s.total}/100 · ${TAG_META[s.actionTag].label}).`
    });
    closeModal();
    setTab('alerts');
  };
  $('btnAddTxnAsset').onclick = () => openAddTxnModal(a.id);
}

// ======================= 3. PORTFOLIO & TAX =======================
function openAddTxnModal(preAssetId = null) {
  openModal(`
    <div class="modal-head">
      <div class="bold" style="font-size:1.05rem;">Log Transaction (Stored Locally)</div>
      <button class="btn btn-icon" id="mClose">✕</button>
    </div>
    <div class="stack">
      <div class="field"><label>Asset</label>
        <select id="tAsset">${bundle.allAssets.map((a) => `<option value="${esc(a.id)}" ${a.id === preAssetId ? 'selected' : ''}>${esc(a.symbol)} — ${esc(a.name)}</option>`).join('')}</select>
      </div>
      <div class="grid-2">
        <div class="field"><label>Type</label>
          <select id="tType"><option>BUY</option><option>SIP</option><option>SELL</option><option>DIVIDEND</option><option>COUPON</option></select>
        </div>
        <div class="field"><label>Date</label><input type="date" id="tDate" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field"><label>Quantity / Units</label><input type="number" step="any" id="tQty" placeholder="10" /></div>
        <div class="field"><label>Price / NAV (₹)</label><input type="number" step="any" id="tPrice" value="${getAssetPrice(bundle.assetMap.get(preAssetId) || bundle.allAssets[0])}" /></div>
      </div>
      <div class="field"><label>Brokerage / STT / Fees (₹)</label><input type="number" step="any" id="tFees" value="0" /></div>
      <button class="btn btn-primary" id="tSave">Save Transaction</button>
    </div>
  `);
  $('mClose').onclick = closeModal;
  $('tAsset').onchange = () => { $('tPrice').value = getAssetPrice(bundle.assetMap.get($('tAsset').value)); };
  $('tSave').onclick = () => {
    const qty = Number($('tQty').value);
    const price = Number($('tPrice').value);
    if (!(qty > 0) || !(price >= 0)) return alert('Enter valid positive qty and price.');
    state.transactions.push({
      id: `tx_${Date.now()}`,
      assetId: $('tAsset').value,
      type: $('tType').value,
      date: $('tDate').value,
      qty,
      price,
      fees: Number($('tFees').value || 0)
    });
    saveState(state);
    closeModal();
    setTab('portfolio');
  };
}

function renderPortfolio() {
  const el = $('view-portfolio');
  const snap = getPortfolioSnapshot();
  const target = recommendAllocation(state.profile);
  const drifts = getDriftAlerts(snap, target);

  // Concentration checks
  const warnings = [];
  const amcTotals = {};
  for (const h of snap.holdings) {
    const w = snap.current > 0 ? (h.currentValue / snap.current) * 100 : 0;
    if (h.asset.assetClass === 'STOCK' && w > 12) warnings.push(`Single stock concentration: ${h.asset.symbol} is ${w.toFixed(1)}% (>12%).`);
    if (h.asset.amcName) amcTotals[h.asset.amcName] = (amcTotals[h.asset.amcName] || 0) + w;
  }
  for (const [amc, w] of Object.entries(amcTotals)) {
    if (w > 35) warnings.push(`AMC concentration: ${amc} holds ${w.toFixed(1)}% of portfolio (>35%).`);
  }

  const eqMfs = bundle.mutualFunds.filter((m) => m.constituents.length > 0);
  const fA = bundle.assetMap.get(overlapSel.a) || eqMfs[0];
  const fB = bundle.assetMap.get(overlapSel.b) || eqMfs[1];
  const overlap = calcFundOverlap(fA, fB);

  const rebalRows = ['coreEquity', 'satelliteEquity', 'debtBonds', 'goldHedge'].map((k) => {
    const cur = snap.bucketVal[k];
    const tgtRs = (snap.current * target[k]) / 100;
    const gap = tgtRs - cur;
    return { label: BUCKET_LABELS[k], cur, curPct: snap.current > 0 ? (cur / snap.current) * 100 : 0, tgtPct: target[k], gap };
  });
  const totalBuyGap = rebalRows.filter((r) => r.gap > 0).reduce((s, r) => s + r.gap, 0);

  el.innerHTML = `
    <div class="card between">
      <div>
        <div class="bold" style="font-size:1.05rem;">Portfolio &amp; Tax Tracker (${TAX_YEAR})</div>
        <div class="muted small">FIFO lots stored privately on your phone — never uploaded to GitHub.</div>
      </div>
      <div class="row">
        <button class="btn btn-primary btn-sm" id="btnAddTxn">+ Add Txn</button>
        <label class="btn btn-sm" style="cursor:pointer;">Import CSV<input id="csvUpload" type="file" accept=".csv" hidden /></label>
        <button class="btn btn-sm" id="btnDemoP">Load Demo</button>
        <button class="btn btn-danger btn-sm" id="btnClearP">Reset</button>
      </div>
    </div>

    <div class="grid-4">
      <div class="card"><div class="kpi-label">Invested</div><div class="kpi-val num">${formatCompactINR(snap.invested)}</div></div>
      <div class="card"><div class="kpi-label">Current</div><div class="kpi-val num">${formatCompactINR(snap.current)}</div></div>
      <div class="card"><div class="kpi-label">XIRR</div><div class="kpi-val num">${snap.portXirr !== null ? `${snap.portXirr.toFixed(2)}%` : '—'}</div></div>
      <div class="card"><div class="kpi-label">Est. Exit Tax (All)</div><div class="kpi-val num warn">${formatCompactINR(snap.holdings.reduce((s, h) => s + h.estExitTax, 0))}</div></div>
    </div>

    ${warnings.length ? `<div class="alert-box alert-warn"><strong>Concentration Diagnostics:</strong><br/>${warnings.map(esc).join('<br/>')}</div>` : ''}

    <div class="card">
      <div class="card-title"><span>Holdings (${snap.holdings.length})</span><span class="small muted">Realized P&amp;L: ${formatINR(snap.realizedPnlInr)}</span></div>
      ${snap.holdings.length === 0 ? '<div class="muted">No holdings yet. Tap <strong>+ Add Txn</strong> or <strong>Load Demo</strong>.</div>' : `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Asset</th><th>Qty</th><th>Avg / LTP</th><th>Value</th><th>P&amp;L</th><th>Tax Lot</th></tr></thead>
            <tbody>
              ${snap.holdings.map((h) => `
                <tr style="cursor:pointer;" data-open-asset="${esc(h.assetId)}">
                  <td><div class="bold">${esc(h.asset.symbol)}</div><div class="small muted">${esc(h.asset.assetClass.replace('_', ' '))}</div></td>
                  <td class="num">${Number(h.qty.toFixed(2))}</td>
                  <td class="num">₹${h.avgCost.toFixed(1)}<br/><span class="muted">₹${h.currentPrice.toFixed(1)}</span></td>
                  <td class="num bold">${formatCompactINR(h.currentValue)}</td>
                  <td class="num ${h.unrealizedPnl >= 0 ? 'pos' : 'neg'}">${h.returnPct >= 0 ? '+' : ''}${h.returnPct.toFixed(1)}%</td>
                  <td class="small num">
                    ${h.minDaysToLtcg ? `<span class="badge badge-amber">STCG (${h.minDaysToLtcg}d→LT)</span>` : '<span class="badge badge-green">LTCG / Slab</span>'}
                    <div class="muted mt-8">Tax ≈ ${formatINR(h.estExitTax)}</div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`}
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-title"><span>Tax-Aware Rebalancing Engine</span>${drifts.length ? `<span class="badge badge-amber">${drifts.length} Drift ≥5%</span>` : '<span class="badge badge-green">On Target</span>'}</div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Bucket</th><th>Actual %</th><th>Target %</th><th>Rebalance Gap</th></tr></thead>
            <tbody>
              ${rebalRows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${r.curPct.toFixed(1)}%</td><td class="num">${r.tgtPct}%</td><td class="num ${r.gap > 0 ? 'pos' : 'warn'}">${r.gap > 0 ? 'Add ' : 'Trim '}${formatCompactINR(Math.abs(r.gap))}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="small muted mt-8">
          ${state.profile.monthlySipInr > 0 && totalBuyGap > 0
            ? `Redirect your ${formatINR(state.profile.monthlySipInr)}/mo SIP into underweight buckets for ~${Math.ceil(totalBuyGap / state.profile.monthlySipInr)} months before selling any profitable STCG lots.`
            : 'Fresh SIP inflows are prioritized before triggering STCG/LTCG taxes.'}
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Mutual Fund Stock Overlap Checker</span><span class="badge ${overlap.overlapPct > 30 ? 'badge-red' : 'badge-green'} num">${overlap.overlapPct}%</span></div>
        <div class="grid-2" style="gap:8px;">
          <select id="ovA">${eqMfs.map((m) => `<option value="${m.id}" ${m.id === fA.id ? 'selected' : ''}>${esc(m.name.split('—')[0].trim())}</option>`).join('')}</select>
          <select id="ovB">${eqMfs.map((m) => `<option value="${m.id}" ${m.id === fB.id ? 'selected' : ''}>${esc(m.name.split('—')[0].trim())}</option>`).join('')}</select>
        </div>
        <div class="small muted mt-8">${overlap.overlapPct > 30 ? '⚠️ High overlap (>30%): consider consolidating to reduce duplicate fees.' : 'Reasonable diversification across sample top holdings.'}</div>
        <div class="stack mt-8" style="gap:5px;">
          ${overlap.shared.map((sh) => `<div class="between small"><span>${esc(sh.name)} (${esc(sh.sector)})</span><span class="num">${sh.wA}% / ${sh.wB}% → <strong>${sh.common}%</strong></span></div>`).join('') || '<div class="muted small">No shared top stocks.</div>'}
        </div>
      </div>
    </div>
  `;

  $('btnAddTxn').onclick = () => openAddTxnModal();
  $('btnDemoP').onclick = () => { state.transactions = structuredClone(bundle.demoTransactions); saveState(state); renderPortfolio(); };
  $('btnClearP').onclick = () => { if (confirm('Clear all local transactions?')) { state.transactions = []; saveState(state); renderPortfolio(); } };
  $('ovA').onchange = () => { overlapSel.a = $('ovA').value; renderPortfolio(); };
  $('ovB').onchange = () => { overlapSel.b = $('ovB').value; renderPortfolio(); };
  $('csvUpload').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const { imported, skipped } = parseCsvTransactions(text, bundle.allAssets);
    if (imported.length) {
      state.transactions.push(...imported);
      saveState(state);
    }
    alert(`Imported: ${imported.length}\nSkipped: ${skipped.length}${skipped.length ? '\n' + skipped.slice(0, 4).join('\n') : ''}`);
    renderPortfolio();
  };
  bindDynamicActions(el);
}

// ======================= 4. CALCULATORS & STRESS LAB =======================
function renderCalculators() {
  const el = $('view-calculators');
  const tabs = [['sip', 'SIP & Step-Up'], ['goal', 'Goal Planner'], ['swp', 'SWP'], ['ladder', 'Bond Ladder'], ['stress', 'Stress Lab']];

  let body = '';
  if (activeCalc === 'sip') {
    body = `
      <div class="grid-4">
        <div class="field"><label>Monthly SIP (₹)</label><input id="cSip" type="number" value="${state.profile.monthlySipInr}" /></div>
        <div class="field"><label>Years</label><input id="cYrs" type="number" value="12" /></div>
        <div class="field"><label>Est. Return % (Non-Guaranteed)</label><input id="cRet" type="number" step="0.5" value="11.5" /></div>
        <div class="field"><label>Annual Step-Up %</label><input id="cStep" type="number" step="1" value="10" /></div>
      </div>
      <div id="cSipOut" class="grid-3 mt-12"></div>
      <div class="chart-box mt-12"><canvas id="chartSip"></canvas></div>`;
  } else if (activeCalc === 'goal') {
    body = `
      <div class="grid-4">
        <div class="field"><label>Goal Cost Today (₹)</label><input id="gTarget" type="number" value="5000000" /></div>
        <div class="field"><label>Years Left</label><input id="gYrs" type="number" value="12" /></div>
        <div class="field"><label>Current Corpus (₹)</label><input id="gCurr" type="number" value="400000" /></div>
        <div class="field"><label>Inflation % / Est. Ret %</label><div class="row" style="flex-wrap:nowrap;"><input id="gInf" type="number" value="6" /><input id="gRet" type="number" value="11" /></div></div>
      </div>
      <div id="cGoalOut" class="grid-3 mt-12"></div>`;
  } else if (activeCalc === 'swp') {
    body = `
      <div class="grid-4">
        <div class="field"><label>Corpus (₹)</label><input id="sCorp" type="number" value="15000000" /></div>
        <div class="field"><label>Monthly Withdrawal (₹)</label><input id="sWd" type="number" value="75000" /></div>
        <div class="field"><label>Est. Return %</label><input id="sRet" type="number" step="0.5" value="8" /></div>
        <div class="field"><label>Horizon (Years)</label><input id="sYrs" type="number" value="25" /></div>
      </div>
      <div id="cSwpOut" class="grid-3 mt-12"></div>`;
  } else if (activeCalc === 'ladder') {
    const ladBonds = bundle.bonds.filter((b) => ['T_BILL', 'G_SEC', 'FRSB'].includes(b.instrumentType)).slice(0, 4);
    body = `
      <div class="row between">
        <div class="field" style="max-width:240px;"><label>Total Ladder Amount (₹)</label><input id="lAmt" type="number" value="400000" /></div>
        <div class="small muted">Splits evenly across 4 sovereign rungs (${state.profile.marginalTaxSlabPct}% tax slab).</div>
      </div>
      <div id="cLadderOut" class="table-wrap mt-12"></div>
      <div class="small muted mt-8">Uses CCIL indicative yields from ${esc(bundle.macro.asOfDate)}. Hold T-Bills/G-Secs to maturity to avoid mark-to-market loss.</div>`;
    el.dataset.ladderCount = ladBonds.length;
  } else {
    const snap = getPortfolioSnapshot();
    const useBuckets = snap.current > 0 ? snap.bucketVal : { coreEquity: 450000, satelliteEquity: 150000, debtBonds: 300000, goldHedge: 100000 };
    const scenarios = runStressTest(useBuckets, snap.avgBondDuration);
    body = `
      <div class="small muted">${snap.current > 0 ? `Simulated on your current ${formatCompactINR(snap.current)} portfolio.` : 'Simulated on illustrative ₹10L moderate portfolio (add holdings to personalize).'}</div>
      <div class="chart-box mt-12"><canvas id="chartStress"></canvas></div>
      <div class="stack mt-12">
        ${scenarios.map((sc) => `
          <div class="alert-box between">
            <div><div class="bold">${esc(sc.name)}</div><div class="small muted">${esc(sc.note)}</div></div>
            <div class="num bold ${sc.impactInr >= 0 ? 'pos' : 'neg'}">${sc.impactInr >= 0 ? '+' : ''}${formatCompactINR(sc.impactInr)} (${sc.impactPct > 0 ? '+' : ''}${sc.impactPct}%)</div>
          </div>`).join('')}
      </div>`;
  }

  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>Calculators &amp; Stress-Test Lab</span></div>
      <div class="chips">${tabs.map(([k, l]) => `<button class="chip ${activeCalc === k ? 'active' : ''}" data-calc="${k}">${l}</button>`).join('')}</div>
      <div class="mt-12">${body}</div>
    </div>`;

  el.querySelectorAll('[data-calc]').forEach((b) => (b.onclick = () => { activeCalc = b.dataset.calc; renderCalculators(); }));

  if (activeCalc === 'sip') {
    const update = () => {
      const r = calcSipProjection({ monthly: +$('cSip').value, years: Math.max(1, +$('cYrs').value), annualReturnPct: +$('cRet').value, stepUpPct: +$('cStep').value });
      $('cSipOut').innerHTML = `
        <div class="alert-box"><div class="kpi-label">Invested</div><div class="bold num" style="font-size:1.15rem;">${formatCompactINR(r.invested)}</div></div>
        <div class="alert-box"><div class="kpi-label">Est. Wealth Gain</div><div class="bold num pos" style="font-size:1.15rem;">${formatCompactINR(r.gain)}</div></div>
        <div class="alert-box"><div class="kpi-label">Est. Corpus</div><div class="bold num" style="font-size:1.15rem;">${formatCompactINR(r.value)}</div></div>`;
      renderChart('sip', 'chartSip', {
        type: 'line',
        data: {
          labels: r.series.map((p) => `Y${p.year}`),
          datasets: [
            { label: 'Invested', data: r.series.map((p) => p.invested), borderColor: '#94a3b8', tension: 0.25 },
            { label: 'Est. Value', data: r.series.map((p) => p.value), borderColor: '#0f766e', backgroundColor: 'rgba(15,118,110,0.12)', fill: true, tension: 0.25 }
          ]
        }
      });
    };
    ['cSip', 'cYrs', 'cRet', 'cStep'].forEach((id) => $(id).addEventListener('input', update));
    update();
  } else if (activeCalc === 'goal') {
    const update = () => {
      const r = calcGoalPlan({ targetInr: +$('gTarget').value, years: Math.max(1, +$('gYrs').value), currentInr: +$('gCurr').value, inflationPct: +$('gInf').value, annualReturnPct: +$('gRet').value });
      $('cGoalOut').innerHTML = `
        <div class="alert-box"><div class="kpi-label">Inflation-Adj Target</div><div class="bold num">${formatCompactINR(r.futureTarget)}</div></div>
        <div class="alert-box"><div class="kpi-label">Current Corpus Grows To</div><div class="bold num">${formatCompactINR(r.currentGrown)}</div></div>
        <div class="alert-box alert-info"><div class="kpi-label">Req. Monthly SIP</div><div class="bold num">${formatINR(r.reqMonthlySip)}/mo</div></div>`;
    };
    ['gTarget', 'gYrs', 'gCurr', 'gInf', 'gRet'].forEach((id) => $(id).addEventListener('input', update));
    update();
  } else if (activeCalc === 'swp') {
    const update = () => {
      const r = calcSwp({ corpus: +$('sCorp').value, monthlyWithdrawal: +$('sWd').value, annualReturnPct: +$('sRet').value, years: Math.max(1, +$('sYrs').value) });
      $('cSwpOut').innerHTML = `
        <div class="alert-box"><div class="kpi-label">Total Withdrawn</div><div class="bold num">${formatCompactINR(r.totalWithdrawn)}</div></div>
        <div class="alert-box"><div class="kpi-label">Ending Corpus</div><div class="bold num">${formatCompactINR(r.endingCorpus)}</div></div>
        <div class="alert-box ${r.exhaustedMonth ? 'alert-danger' : 'alert-ok'}"><div class="kpi-label">Status</div><div class="bold num">${r.exhaustedMonth ? `Runs out in ${(r.exhaustedMonth / 12).toFixed(1)} yrs` : 'Sustainable'}</div></div>`;
    };
    ['sCorp', 'sWd', 'sRet', 'sYrs'].forEach((id) => $(id).addEventListener('input', update));
    update();
  } else if (activeCalc === 'ladder') {
    const ladBonds = bundle.bonds.filter((b) => ['T_BILL', 'G_SEC', 'FRSB'].includes(b.instrumentType)).slice(0, 4);
    const update = () => {
      const perRung = Math.max(0, +$('lAmt').value) / ladBonds.length;
      $('cLadderOut').innerHTML = `<table><thead><tr><th>Rung / Instrument</th><th>Maturity</th><th>Alloc (₹)</th><th>YTM</th><th>Post-Tax</th></tr></thead><tbody>
        ${ladBonds.map((b) => {
          const ty = calcPostTaxBondYield(b, state.profile.marginalTaxSlabPct, bundle.macro.indiaCpiYoyPct);
          return `<tr><td><strong>${esc(b.symbol)}</strong><div class="small muted">${esc(b.instrumentType)}</div></td><td class="num">${esc(b.maturityDate)}</td><td class="num">${formatINR(perRung)}</td><td class="num">${b.ytmPct.toFixed(2)}%</td><td class="num pos">${ty.postTaxYieldPct.toFixed(2)}%</td></tr>`;
        }).join('')}</tbody></table>`;
    };
    $('lAmt').addEventListener('input', update);
    update();
  } else {
    const snap = getPortfolioSnapshot();
    const useBuckets = snap.current > 0 ? snap.bucketVal : { coreEquity: 450000, satelliteEquity: 150000, debtBonds: 300000, goldHedge: 100000 };
    const scenarios = runStressTest(useBuckets, snap.avgBondDuration);
    renderChart('stress', 'chartStress', {
      type: 'bar',
      data: {
        labels: scenarios.map((s) => s.name),
        datasets: [{ label: 'Impact %', data: scenarios.map((s) => s.impactPct), backgroundColor: scenarios.map((s) => (s.impactInr >= 0 ? '#059669' : '#dc2626')), borderRadius: 6 }]
      }
    });
  }
}

// ======================= 5. ALERTS & AUDIT JOURNAL =======================
function renderAlerts() {
  const el = $('view-alerts');
  el.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-title"><span>Price / NAV / YTM Alerts</span></div>
        <div class="row" style="gap:6px;">
          <input id="alSym" placeholder="Symbol (e.g. TCS)" style="width:120px; flex:0 0 auto;" />
          <input id="alLbl" placeholder="Target condition" style="flex:1;" />
          <button class="btn btn-primary btn-sm" id="alAdd">Add</button>
        </div>
        <div class="mt-12">
          ${state.alerts.map((al, i) => `
            <div class="list-item" style="cursor:default;">
              <div><div class="bold">${esc(al.symbol)} <span class="badge ${al.triggered ? 'badge-amber' : 'badge-muted'}">${al.triggered ? 'Triggered' : 'Watching'}</span></div><div class="small muted">${esc(al.label)}</div></div>
              <button class="btn btn-sm" data-del-alert="${i}">✕</button>
            </div>`).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Macro &amp; Market News Feed</span></div>
        ${bundle.news.map((n) => `
          <div class="list-item" style="cursor:default;">
            <div>
              <div class="bold small">${esc(n.title)}</div>
              <div class="muted small mt-8">${esc(n.summary)}</div>
              <div class="row mt-8" style="gap:5px;"><span class="badge badge-muted">${esc(n.sourceName)} · ${esc(n.publishedAt)}</span><span class="badge ${n.sentiment === 'POSITIVE' ? 'badge-green' : n.sentiment === 'NEGATIVE' ? 'badge-red' : 'badge-amber'}">${esc(n.sentiment)}</span></div>
            </div>
          </div>`).join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>Decision Audit Journal</span><span class="small muted">${state.journal.length} entries</span></div>
      <div class="row">
        <input id="jSym" placeholder="Symbol" style="width:110px; flex:0 0 auto;" />
        <select id="jAct" style="width:130px; flex:0 0 auto;"><option>BOUGHT</option><option>SIP_STARTED</option><option>HELD</option><option>SKIPPED</option><option>SOLD</option></select>
        <input id="jNote" placeholder="Why did you make this decision?" style="flex:1; min-width:160px;" />
        <button class="btn btn-primary btn-sm" id="jAdd">Log</button>
      </div>
      <div class="mt-12">
        ${state.journal.length === 0 ? '<div class="muted small">No journal entries yet — save a Research Brief snapshot or log a decision above.</div>' : state.journal.map((j) => `
          <div class="list-item" style="cursor:default;">
            <div>
              <div class="bold small">${esc(j.symbol || 'PORTFOLIO')} · <span class="badge badge-blue">${esc(j.actionTag || j.actionTaken || j.entryType)}</span></div>
              <div class="small muted">${esc(j.notes || '')}</div>
            </div>
            <div class="small muted num" style="text-align:right;">${esc(j.timestamp.slice(0, 10))}${j.score ? `<br/>Score ${j.score}` : ''}</div>
          </div>`).join('')}
      </div>
    </div>
  `;

  $('alAdd').onclick = () => {
    const sym = $('alSym').value.trim().toUpperCase();
    const lbl = $('alLbl').value.trim();
    if (!sym || !lbl) return;
    state.alerts.unshift({ id: `a_${Date.now()}`, symbol: sym, label: lbl, triggered: false });
    saveState(state); renderAlerts();
  };
  el.querySelectorAll('[data-del-alert]').forEach((b) => (b.onclick = () => {
    state.alerts.splice(Number(b.dataset.delAlert), 1);
    saveState(state); renderAlerts();
  }));
  $('jAdd').onclick = () => {
    const note = $('jNote').value.trim();
    if (!note) return;
    logJournalEntry(state, { entryType: 'USER_DECISION', symbol: $('jSym').value.trim().toUpperCase() || 'PORTFOLIO', actionTaken: $('jAct').value, notes: note });
    renderAlerts();
  };
}

// ======================= 6. PROFILE, RISK QUIZ & BACKUP =======================
function renderProfile() {
  const el = $('view-profile');
  const p = state.profile;
  const alloc = recommendAllocation(p);

  el.innerHTML = `
    <div class="card">
      <div class="card-title"><span>Investor Onboarding &amp; Risk Profile</span><span class="badge badge-blue">${TAX_YEAR}</span></div>
      <div class="grid-3">
        <div class="field"><label>Age</label><input id="pAge" type="number" value="${p.age}" /></div>
        <div class="field"><label>Monthly Income (₹)</label><input id="pInc" type="number" value="${p.monthlyIncomeInr}" /></div>
        <div class="field"><label>Monthly Expenses (₹)</label><input id="pExp" type="number" value="${p.monthlyExpensesInr}" /></div>
        <div class="field"><label>Emergency Fund (₹)</label><input id="pEf" type="number" value="${p.emergencyFundInr}" /></div>
        <div class="field"><label>Monthly SIP Capacity (₹)</label><input id="pSip" type="number" value="${p.monthlySipInr}" /></div>
        <div class="field"><label>Investment Horizon (Yrs)</label><input id="pHor" type="number" value="${p.horizonYears}" /></div>
        <div class="field"><label>Income Tax Slab (New Regime)</label>
          <select id="pSlab">${getNewRegimeSlabs().map((s) => `<option value="${s.value}" ${Number(p.marginalTaxSlabPct) === s.value ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
        </div>
        <div class="field"><label>Risk Profile (or use Quiz below)</label>
          <select id="pRisk"><option value="CONSERVATIVE" ${p.riskProfile === 'CONSERVATIVE' ? 'selected' : ''}>Conservative</option><option value="MODERATE" ${p.riskProfile === 'MODERATE' ? 'selected' : ''}>Moderate</option><option value="AGGRESSIVE" ${p.riskProfile === 'AGGRESSIVE' ? 'selected' : ''}>Aggressive</option></select>
        </div>
      </div>

      <div class="alert-box ${alloc.emergencyWarning ? 'alert-danger' : 'alert-ok'} mt-12">
        <strong>Target Allocation (${alloc.coreEquity}% Core / ${alloc.satelliteEquity}% Sat / ${alloc.debtBonds}% Debt / ${alloc.goldHedge}% Gold)</strong>
        <div class="small mt-8">${esc(alloc.rationale)}</div>
      </div>

      <div class="row mt-12"><button class="btn btn-primary" id="pSave">Save Profile &amp; Recalculate Scores</button></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-title"><span>Quick Risk Tolerance Quiz</span></div>
        <div class="stack">
          <div class="field"><label>1. If your equity portfolio falls 20% in a crash, you...</label>
            <select id="q1"><option value="1">Sell to prevent further loss</option><option value="2" selected>Hold calmly and wait</option><option value="3">Invest more via SIPs</option></select>
          </div>
          <div class="field"><label>2. Primary goal?</label>
            <select id="q2"><option value="1">Capital safety &amp; regular income</option><option value="2" selected>Balanced inflation-beating growth</option><option value="3">Maximum long-term wealth</option></select>
          </div>
          <div class="field"><label>3. Income stability?</label>
            <select id="q3"><option value="1">Variable / uncertain</option><option value="2" selected>Steady salaried</option><option value="3">High surplus / dual income</option></select>
          </div>
          <button class="btn" id="qApply">Compute Risk Tier</button>
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Private Phone Backup / Restore</span></div>
        <div class="small muted">Because GitHub Pages has no cloud DB, your portfolio stays inside your phone's browser. Back up a JSON file anytime.</div>
        <div class="row mt-12">
          <button class="btn btn-primary" id="btnExport">Export Backup JSON</button>
          <label class="btn" style="cursor:pointer;">Restore JSON<input id="inpRestore" type="file" accept=".json" hidden /></label>
        </div>
        <div class="small muted mt-12"><strong>Active Tax Rules (${TAX_YEAR}):</strong><br/>${Object.values(TAX_RULES).map((r) => `• ${esc(r.label)}: ${esc(r.note)}`).join('<br/>')}</div>
      </div>
    </div>
  `;

  $('pSave').onclick = () => {
    state.profile = {
      ...state.profile,
      age: Number($('pAge').value || 30),
      monthlyIncomeInr: Number($('pInc').value || 0),
      monthlyExpensesInr: Number($('pExp').value || 0),
      emergencyFundInr: Number($('pEf').value || 0),
      monthlySipInr: Number($('pSip').value || 0),
      horizonYears: Number($('pHor').value || 10),
      marginalTaxSlabPct: Number($('pSlab').value),
      riskProfile: $('pRisk').value
    };
    state.onboarded = true;
    saveState(state);
    recomputeScores();
    renderProfile();
    alert('Profile saved! Scores, Post-Tax Yields, and Target Allocation updated.');
  };
  $('qApply').onclick = () => {
    const sum = +$('q1').value + +$('q2').value + +$('q3').value;
    const tier = sum <= 4 ? 'CONSERVATIVE' : sum <= 7 ? 'MODERATE' : 'AGGRESSIVE';
    $('pRisk').value = tier;
    alert(`Quiz result: ${tier}. Tap "Save Profile" to apply.`);
  };
  $('btnExport').onclick = () => exportBackupJson(state);
  $('inpRestore').onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      state = { ...state, ...parsed };
      saveState(state);
      alert('Backup restored!');
      setTab('dashboard');
    } catch { alert('Invalid backup JSON file.'); }
  };
}

function bindDynamicActions(root) {
  root.querySelectorAll('[data-open-asset]').forEach((el) => (el.onclick = () => openResearchModal(el.dataset.openAsset)));
  root.querySelectorAll('[data-go]').forEach((el) => (el.onclick = () => setTab(el.dataset.go)));
}

// ======================= BOOT =======================
async function init() {
  applyTheme(state.theme || 'light');
  $('themeToggle').onclick = () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    renderActiveTab();
  };
  document.querySelectorAll('[data-tab]').forEach((btn) => (btn.onclick = () => setTab(btn.dataset.tab)));
  $('modalBackdrop').onclick = (e) => { if (e.target.id === 'modalBackdrop') closeModal(); };

  try {
    bundle = await loadMarketBundle();
    $('modeBadge').textContent = bundle.meta.hasLiveOverlay ? 'LIVE + REF' : 'DEMO MODE';
    $('modeBadge').className = `badge ${bundle.meta.hasLiveOverlay ? 'badge-green' : 'badge-demo'}`;
    $('freshnessTop').textContent = `Data: ${bundle.macro.asOfDate}`;
    renderActiveTab();
  } catch (err) {
    $('view-dashboard').innerHTML = `<div class="alert-box alert-danger"><strong>Startup Error:</strong> ${esc(err.message)}</div>`;
  }
}

init();
