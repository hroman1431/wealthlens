// WealthLens — Deterministic Quantitative Engine
// All scores, returns, yields, and stress tests run strictly in code.

import { calcPostTaxBondYield } from './tax.js';

export function clamp(val, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, val));
}

export function formatINR(val, decimals = 0) {
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  return (
    sign +
    '₹' +
    Math.abs(n).toLocaleString('en-IN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    })
  );
}

export function formatCompactINR(val) {
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return formatINR(n, 0);
}

export function cagr(startVal, endVal, years) {
  if (startVal <= 0 || endVal <= 0 || years <= 0) return 0;
  return (Math.pow(endVal / startVal, 1 / years) - 1) * 100;
}

// Robust XIRR using Newton-Raphson + Bisection fallback
export function xirr(cashflows) {
  if (!cashflows || cashflows.length < 2) return null;
  const hasPos = cashflows.some((c) => c.amount > 0);
  const hasNeg = cashflows.some((c) => c.amount < 0);
  if (!hasPos || !hasNeg) return null;

  const parse = (d) => Date.parse(d + (d.length === 10 ? 'T00:00:00Z' : ''));
  const t0 = Math.min(...cashflows.map((c) => parse(c.date)));
  const cf = cashflows.map((c) => ({
    amt: c.amount,
    yrs: (parse(c.date) - t0) / (365.0 * 86400000)
  }));

  const npv = (r) => cf.reduce((s, c) => s + c.amt / Math.pow(1 + r, c.yrs), 0);
  const dnpv = (r) => cf.reduce((s, c) => s - (c.yrs * c.amt) / Math.pow(1 + r, c.yrs + 1), 0);

  let rate = 0.12;
  for (let i = 0; i < 60; i++) {
    const f = npv(rate);
    const df = dnpv(rate);
    if (Math.abs(f) < 1e-6) return rate * 100;
    if (Math.abs(df) < 1e-10) break;
    const next = rate - f / df;
    if (!Number.isFinite(next) || next <= -0.99 || next > 10) break;
    rate = next;
  }

  // Bisection fallback
  let lo = -0.95;
  let hi = 5.0;
  let fLo = npv(lo);
  let fHi = npv(hi);
  if (fLo * fHi > 0) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-5) return mid * 100;
    if (fLo * fMid < 0) {
      hi = mid;
      fHi = fMid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return ((lo + hi) / 2) * 100;
}

export function getAssetPrice(asset) {
  if (!asset) return 0;
  return Number(asset.priceInr ?? asset.navInr ?? asset.marketPriceInr ?? asset.cleanPriceInr ?? 0);
}

export function getAssetBucket(asset) {
  if (!asset) return 'debtBonds';
  if (asset.assetClass === 'GOVT_BOND') return asset.instrumentType === 'SGB' ? 'goldHedge' : 'debtBonds';
  if (asset.assetClass === 'ETF') {
    if (asset.category.toLowerCase().includes('gold')) return 'goldHedge';
    if (asset.category.toLowerCase().includes('liquid')) return 'debtBonds';
    if (asset.category.toLowerCase().includes('international')) return 'satelliteEquity';
    return 'coreEquity';
  }
  if (asset.assetClass === 'MUTUAL_FUND') {
    if (asset.category.toLowerCase().includes('debt')) return 'debtBonds';
    if (asset.category.toLowerCase().includes('mid') || asset.category.toLowerCase().includes('small')) {
      return 'satelliteEquity';
    }
    return 'coreEquity';
  }
  return asset.capTier === 'LARGE' ? 'coreEquity' : 'satelliteEquity';
}

export function recommendAllocation(profile) {
  const expenses = Math.max(0, Number(profile.monthlyExpensesInr || 0));
  const ef = Math.max(0, Number(profile.emergencyFundInr || 0));
  const emergencyMonths = expenses > 0 ? ef / expenses : 12;
  const emergencyWarning = expenses > 0 && emergencyMonths < 6;

  let core = 45, sat = 15, debt = 30, gold = 10;
  const rp = profile.riskProfile || 'MODERATE';
  const h = Number(profile.horizonYears || 10);

  if (rp === 'CONSERVATIVE' || h <= 3) {
    core = 20; sat = 5; debt = 65; gold = 10;
  } else if (rp === 'AGGRESSIVE' && h >= 7) {
    core = 50; sat = 25; debt = 15; gold = 10;
  } else if (rp === 'MODERATE') {
    core = 45; sat = 15; debt = 30; gold = 10;
  }

  // Defensive tilt if age > 50
  if (Number(profile.age || 30) >= 50) {
    const shift = Math.min(10, core - 15);
    core -= shift;
    debt += shift;
  }

  // Short-horizon cap
  if (h < 3) {
    debt = Math.max(debt, 75);
    core = 15;
    sat = 0;
    gold = 10;
  }

  const rationale = emergencyWarning
    ? `Emergency fund covers only ${emergencyMonths.toFixed(1)} months (target: 6+). Prioritize T-Bills / Liquid Funds first before adding fresh equity risk.`
    : `${rp} profile over ${h} yrs: anchors growth in Core Equity (${core}%) while using Debt/G-Secs (${debt}%) and Gold (${gold}%) to cushion rate hikes & inflation.`;

  return {
    coreEquity: core,
    satelliteEquity: sat,
    debtBonds: debt,
    goldHedge: gold,
    emergencyMonths,
    emergencyWarning,
    rationale
  };
}

function actionTagFromScore(score, redFlags, assetClass, horizon) {
  if (redFlags.some((r) => r.severity === 'HIGH') || score < 46) return 'AVOID_HIGH_RISK';
  if (score >= 76) return assetClass === 'MUTUAL_FUND' ? 'SIP_CANDIDATE' : 'RESEARCH_ACCUMULATE';
  if (score >= 64) return assetClass === 'MUTUAL_FUND' && horizon === 'LONG' ? 'SIP_CANDIDATE' : 'HOLD';
  return 'WATCHLIST';
}

// Dedicated 0-100 multi-factor scorer (never evaluates a bond like a stock)
export function scoreAsset(asset, macro, profile) {
  const slabPct = Number(profile?.marginalTaxSlabPct ?? 30);
  const cpi = Number(macro?.indiaCpiYoyPct ?? 6.17);
  const redFlags = [];
  const triggers = [];
  let subScores = {};
  let total = 50;

  if (asset.assetClass === 'STOCK') {
    const isBank = /bank|financ/i.test(asset.category || '');
    const roeScore = clamp((asset.roePct / 22) * 100);
    const roceScore = clamp((asset.rocePct / 25) * 100);
    const growthScore = clamp(((asset.profitCagr3y + asset.profitCagr5y) / 2 / 20) * 100);
    const fcfBonus = isBank ? 70 : asset.fcfCr > 0 ? 85 : 25;
    const fundamental = roeScore * 0.3 + roceScore * 0.3 + growthScore * 0.25 + fcfBonus * 0.15;

    const peVsSec = asset.sectorMedianPe > 0 ? (asset.sectorMedianPe / asset.pe) * 65 : 50;
    const peVs5y = asset.pe5yMedian > 0 ? (asset.pe5yMedian / asset.pe) * 65 : 50;
    const mosPct = asset.intrinsicHigh ? ((asset.intrinsicHigh - asset.priceInr) / asset.intrinsicHigh) * 100 : 0;
    const mosScore = clamp(50 + mosPct * 2);
    const valuation = clamp(peVsSec * 0.35 + peVs5y * 0.35 + mosScore * 0.3);

    let momentum = 50;
    if (asset.priceInr > asset.sma50) momentum += 15; else momentum -= 10;
    if (asset.priceInr > asset.sma200) momentum += 15; else momentum -= 12;
    if (asset.rsi14 >= 42 && asset.rsi14 <= 66) momentum += 14;
    else if (asset.rsi14 > 72) momentum -= 10;
    else if (asset.rsi14 < 35) momentum -= 8;
    if (asset.macd > asset.macdSignal) momentum += 8;
    momentum = clamp(momentum);

    let risk = 82;
    if (!isBank && asset.debtToEquity > 0.8) risk -= 30;
    else if (!isBank && asset.debtToEquity > 0.4) risk -= 12;
    if (asset.promoterPledgePct > 10) risk -= 35;
    if (!isBank && asset.interestCoverage < 4) risk -= 25;
    if (asset.opmLatestPct < asset.opm3yAvgPct - 2) risk -= 15;
    risk = clamp(risk);

    const macroScore = clamp(
      70 - (cpi > 6 ? 12 : 0) + (asset.category === 'IT Services' && macro.usdInr > 84 ? 8 : 0) + (isBank ? 4 : 0)
    );

    if (asset.promoterPledgePct > 10) {
      redFlags.push({ severity: 'HIGH', text: `Promoter pledge at ${asset.promoterPledgePct}% (>10% governance red flag).` });
    }
    if (!isBank && asset.fcfCr < 0) {
      redFlags.push({ severity: 'HIGH', text: `Negative Free Cash Flow (${formatCompactINR(asset.fcfCr * 1e7)}).` });
    }
    if (!isBank && asset.debtToEquity > 1.0) {
      redFlags.push({ severity: 'MEDIUM', text: `Elevated Debt/Equity of ${asset.debtToEquity.toFixed(2)} in high-rate regime.` });
    }
    if (asset.pe > asset.pe5yMedian * 1.25) {
      redFlags.push({ severity: 'MEDIUM', text: `P/E (${asset.pe}) is >25% above 5Y median (${asset.pe5yMedian}).` });
    }
    if (asset.rsi14 > 67) {
      redFlags.push({ severity: 'LOW', text: `Momentum extended (RSI ${asset.rsi14}); stagger entries.` });
    }

    subScores = {
      'Fundamentals (35%)': Math.round(fundamental),
      'Valuation (25%)': Math.round(valuation),
      'Technicals (15%)': Math.round(momentum),
      'Risk/Gov (15%)': Math.round(risk),
      'Macro Fit (10%)': Math.round(macroScore)
    };
    total = fundamental * 0.35 + valuation * 0.25 + momentum * 0.15 + risk * 0.15 + macroScore * 0.1;

    triggers.push(`Downgrade if ROE drops below 15% or promoter pledge exceeds 5%.`);
    triggers.push(`Upgrade entry zone if P/E compresses below 5Y median (${asset.pe5yMedian}).`);
  } else if (asset.assetClass === 'MUTUAL_FUND') {
    const isDebt = asset.category.toLowerCase().includes('debt');
    const rollingScore = isDebt
      ? clamp(((asset.rolling3y || 6) / 7.5) * 85)
      : clamp(((asset.rolling3y * 0.4 + asset.rolling5y * 0.6) / 18) * 85);
    const riskAdj = clamp(asset.sharpe * 62 + (asset.alpha > 0 ? Math.min(20, asset.alpha * 4) : 0));
    const costEff = clamp(100 - asset.expenseRatioPct * (isDebt ? 120 : 55) - asset.turnoverPct * 0.22);
    const mgrScale = clamp(Math.min(100, asset.managerTenureYrs * 8.5 + (asset.aumCr >= 1000 && asset.aumCr <= 95000 ? 15 : 0)));
    const drawdown = isDebt ? clamp(95 + asset.maxDrawdownPct * 6) : clamp(100 + asset.maxDrawdownPct * 2.1);

    if (asset.planType !== 'DIRECT_GROWTH') {
      redFlags.push({ severity: 'MEDIUM', text: 'Not a Direct-Growth plan — higher recurring expense drag.' });
    }
    if (asset.expenseRatioPct > (isDebt ? 0.55 : 1.0)) {
      redFlags.push({ severity: 'LOW', text: `Expense ratio (${asset.expenseRatioPct}%) is above lean direct benchmark.` });
    }
    if (!isDebt && asset.turnoverPct > 50) {
      redFlags.push({ severity: 'LOW', text: `High portfolio turnover (${asset.turnoverPct}%) raises churn cost.` });
    }

    subScores = {
      'Rolling Consistency (30%)': Math.round(rollingScore),
      'Risk-Adj Return (25%)': Math.round(riskAdj),
      'Cost & Efficiency (15%)': Math.round(costEff),
      'Manager & Scale (15%)': Math.round(mgrScale),
      'Drawdown/Macro (15%)': Math.round(drawdown)
    };
    total = rollingScore * 0.3 + riskAdj * 0.25 + costEff * 0.15 + mgrScale * 0.15 + drawdown * 0.15;

    triggers.push(`Review/Hold if 3Y rolling median falls below benchmark for 2 quarters.`);
    triggers.push(`Exit/Switch watch if fund manager departs or TER rises >0.25%.`);
  } else if (asset.assetClass === 'ETF') {
    const premPct = asset.inavInr > 0 ? ((asset.marketPriceInr - asset.inavInr) / asset.inavInr) * 100 : 0;
    const tracking = clamp(100 - asset.trackingErrorPct * 180);
    const liquidity = clamp(100 - asset.bidAskSpreadBps * 2.2 + (asset.avgDailyVolInr > 5e8 ? 10 : -10));
    const cost = clamp(100 - asset.expenseRatioPct * 80);
    const inavScore = clamp(100 - Math.abs(premPct) * 28);
    const macroFit = asset.category.toLowerCase().includes('gold') && cpi > 5.5 ? 85 : 70;

    if (Math.abs(premPct) >= 1.5) {
      redFlags.push({
        severity: 'HIGH',
        text: `Price trades at ${premPct > 0 ? '+' : ''}${premPct.toFixed(2)}% vs iNAV (₹${asset.inavInr}). Avoid market orders.`
      });
    } else if (Math.abs(premPct) >= 0.6) {
      redFlags.push({ severity: 'LOW', text: `Moderate iNAV gap (${premPct.toFixed(2)}%). Use limit orders only.` });
    }
    if (asset.bidAskSpreadBps > 20) {
      redFlags.push({ severity: 'MEDIUM', text: `Wide bid-ask spread (${asset.bidAskSpreadBps} bps).` });
    }

    subScores = {
      'Tracking Eff. (35%)': Math.round(tracking),
      'Liquidity & Spread (25%)': Math.round(liquidity),
      'Cost / TER (20%)': Math.round(cost),
      'iNAV Gap (15%)': Math.round(inavScore),
      'Macro (5%)': Math.round(macroFit)
    };
    total = tracking * 0.35 + liquidity * 0.25 + cost * 0.2 + inavScore * 0.15 + macroFit * 0.05;

    triggers.push(`Avoid/Pause buys whenever |Market − iNAV| exceeds 1.0%.`);
    triggers.push(`Downgrade if tracking error crosses 0.50% or daily volume dries up.`);
  } else if (asset.assetClass === 'GOVT_BOND') {
    const ty = calcPostTaxBondYield(asset, slabPct, cpi);
    const fdPostTax = macro.bankFd1yBenchmarkPct * (1 - (slabPct * 1.04) / 100);
    const yieldScore =
      asset.instrumentType === 'SGB'
        ? clamp(72 + (asset.sgbPremiumDiscountPct < 0 ? Math.abs(asset.sgbPremiumDiscountPct) * 6 : -asset.sgbPremiumDiscountPct * 8))
        : clamp(55 + (ty.postTaxYieldPct - fdPostTax) * 28);
    const realScore = asset.instrumentType === 'SGB' ? 75 : clamp(60 + ty.realYieldPct * 12);
    // In RBI tightening regime (repo >= 6%), lower duration protects capital
    const durFit =
      macro.rbiStance?.toLowerCase().includes('tight')
        ? clamp(95 - asset.modifiedDuration * 7.5)
        : clamp(85 - Math.abs(asset.modifiedDuration - 3) * 5);
    const access = asset.instrumentType === 'T_BILL' || asset.instrumentType === 'G_SEC' ? 92 : asset.instrumentType === 'FRSB' ? 70 : 78;
    const credit = asset.sovereignBacked ? 98 : 65;

    if (asset.modifiedDuration > 5 && macro.rbiStance?.toLowerCase().includes('tight')) {
      redFlags.push({
        severity: 'MEDIUM',
        text: `Long duration (${asset.modifiedDuration}y): ~${(asset.modifiedDuration).toFixed(1)}% price drop if yields rise 100 bps.`
      });
    }
    if (asset.instrumentType === 'SGB') {
      redFlags.push({
        severity: 'LOW',
        text: 'Post-Apr 2026 rule: secondary-market SGB buyers pay LTCG (12.5%) even at maturity.'
      });
    }
    if (asset.instrumentType === 'FRSB') {
      redFlags.push({
        severity: 'LOW',
        text: `Floating coupon resets semi-annually (next: ${asset.nextResetDate}). Lock-in applies (7 yrs).`
      });
    }

    subScores = {
      'Post-Tax Yield (35%)': Math.round(yieldScore),
      'Real Yield vs CPI (20%)': Math.round(realScore),
      'Rate Sensitivity (20%)': Math.round(durFit),
      'Liquidity/Access (15%)': Math.round(access),
      'Sovereign Credit (10%)': Math.round(credit)
    };
    total = yieldScore * 0.35 + realScore * 0.2 + durFit * 0.2 + access * 0.15 + credit * 0.1;

    triggers.push(`Switch preference to longer G-Secs if RBI signals rate-cut pivot.`);
    triggers.push(`Compare against post-tax Bank FD equivalent (${ty.fdEquivalentPreTaxPct.toFixed(2)}% pre-tax).`);
  }

  const finalScore = Math.round(clamp(total));
  const actionTag = actionTagFromScore(finalScore, redFlags, asset.assetClass, asset.horizon);
  return { total: finalScore, subScores, actionTag, triggers, redFlags, horizonFit: asset.horizon };
}

// Mutual Fund Stock Overlap Checker (sum of min weights by ISIN)
export function calcFundOverlap(fundA, fundB) {
  if (!fundA?.constituents?.length || !fundB?.constituents?.length) {
    return { overlapPct: 0, shared: [] };
  }
  const mapB = new Map(fundB.constituents.map((c) => [c.isin, c]));
  let overlapPct = 0;
  const shared = [];
  for (const cA of fundA.constituents) {
    const cB = mapB.get(cA.isin);
    if (cB) {
      const common = Math.min(cA.weightPct, cB.weightPct);
      overlapPct += common;
      shared.push({ name: cA.name, sector: cA.sector, wA: cA.weightPct, wB: cB.weightPct, common });
    }
  }
  shared.sort((a, b) => b.common - a.common);
  return { overlapPct: Number(overlapPct.toFixed(2)), shared };
}

export function calcSipProjection({ monthly, years, annualReturnPct, stepUpPct = 0 }) {
  const r = annualReturnPct / 100 / 12;
  let value = 0;
  let invested = 0;
  let currSip = monthly;
  const series = [];

  for (let y = 1; y <= years; y++) {
    for (let m = 0; m < 12; m++) {
      invested += currSip;
      value = (value + currSip) * (1 + r);
    }
    series.push({ year: y, invested: Math.round(invested), value: Math.round(value) });
    currSip *= 1 + stepUpPct / 100;
  }
  return { invested: Math.round(invested), value: Math.round(value), gain: Math.round(value - invested), series };
}

export function calcGoalPlan({ targetInr, years, currentInr = 0, annualReturnPct = 11, inflationPct = 6 }) {
  const futureTarget = targetInr * Math.pow(1 + inflationPct / 100, years);
  const currentGrown = currentInr * Math.pow(1 + annualReturnPct / 100, years);
  const gap = Math.max(0, futureTarget - currentGrown);
  const r = annualReturnPct / 100 / 12;
  const n = years * 12;
  const reqSip = n > 0 && r > 0 ? (gap * r) / ((Math.pow(1 + r, n) - 1) * (1 + r)) : 0;
  return {
    futureTarget: Math.round(futureTarget),
    currentGrown: Math.round(currentGrown),
    reqMonthlySip: Math.round(reqSip)
  };
}

export function calcSwp({ corpus, monthlyWithdrawal, annualReturnPct = 8, years = 20 }) {
  const r = annualReturnPct / 100 / 12;
  let bal = corpus;
  let withdrawn = 0;
  let exhaustedMonth = null;
  for (let m = 1; m <= years * 12; m++) {
    bal = bal * (1 + r) - monthlyWithdrawal;
    withdrawn += monthlyWithdrawal;
    if (bal <= 0) {
      exhaustedMonth = m;
      bal = 0;
      break;
    }
  }
  return { endingCorpus: Math.round(bal), totalWithdrawn: Math.round(withdrawn), exhaustedMonth };
}

export function runStressTest(bucketValues, avgBondDuration = 3.2) {
  const eq = (bucketValues.coreEquity || 0) + (bucketValues.satelliteEquity || 0);
  const debt = bucketValues.debtBonds || 0;
  const gold = bucketValues.goldHedge || 0;
  const total = Math.max(1, eq + debt + gold);

  const scenarios = [
    {
      name: 'Equity Crash (-20%)',
      impactInr: eq * -0.2 + gold * 0.04,
      note: 'Assumes Nifty/Midcaps fall 20%; gold acts as partial hedge (+4%).'
    },
    {
      name: 'RBI Repo Hike (+100 bps)',
      impactInr: eq * -0.06 - debt * (avgBondDuration * 0.01) + gold * -0.02,
      note: `Duration hit ≈ −${avgBondDuration.toFixed(1)}% on fixed debt; equity P/E compresses.`
    },
    {
      name: 'RBI Rate Cut (−100 bps)',
      impactInr: eq * 0.07 + debt * (avgBondDuration * 0.01) + gold * 0.03,
      note: `Mark-to-market tailwind (+${avgBondDuration.toFixed(1)}%) on fixed-rate G-Secs.`
    },
    {
      name: 'Elevated Inflation (8%+ CPI)',
      impactInr: eq * -0.08 - debt * 0.03 + gold * 0.1,
      note: 'Real value erodes on fixed yields while gold typically helps offset CPI.'
    }
  ];

  return scenarios.map((s) => ({
    ...s,
    impactInr: Math.round(s.impactInr),
    impactPct: Number(((s.impactInr / total) * 100).toFixed(2))
  }));
}

// Safe deterministic Natural-Language Screener parser (no AI hallucination)
export function parseNaturalQuery(query) {
  const q = (query || '').toLowerCase();
  // Detect SIP planning query
  const sipMatch = q.match(/(?:₹|rs\.?|inr)?\s*([\d,]+)\s*(?:\/?\s*(?:mo|month|pm))/);
  const yrMatch = q.match(/(\d+)\s*(?:yr|year)/);
  if (q.includes('sip') && sipMatch) {
    const amount = Number(sipMatch[1].replace(/,/g, ''));
    const years = yrMatch ? Number(yrMatch[1]) : 10;
    const risk = q.includes('aggress') ? 'AGGRESSIVE' : q.includes('conserv') ? 'CONSERVATIVE' : 'MODERATE';
    return { mode: 'SIP_PLAN', amount, years, risk };
  }

  const filters = {
    assetClass: 'ALL',
    capTier: null,
    minRoce: null,
    maxDe: null,
    belowPe5y: false,
    horizon: null
  };

  if (/stock|share|large.?cap|mid.?cap|small.?cap/.test(q)) filters.assetClass = 'STOCK';
  else if (/fund|mutual|elss|flexi/.test(q)) filters.assetClass = 'MUTUAL_FUND';
  else if (/etf|goldbees|niftybees|inav/.test(q)) filters.assetClass = 'ETF';
  else if (/bond|g-?sec|t-?bill|tbill|sdl|frsb|sgb/.test(q)) filters.assetClass = 'GOVT_BOND';

  if (/large/.test(q)) filters.capTier = 'LARGE';
  else if (/mid/.test(q)) filters.capTier = 'MID';
  else if (/small/.test(q)) filters.capTier = 'SMALL';

  const roceM = q.match(/roce\s*(?:above|>|>=)\s*(\d+)/);
  if (roceM) filters.minRoce = Number(roceM[1]);
  if (/low debt|debt.?free/.test(q)) filters.maxDe = 0.5;
  if (/below.*median|undervalued|cheap/.test(q)) filters.belowPe5y = true;
  if (/short/.test(q)) filters.horizon = 'SHORT';
  else if (/medium/.test(q)) filters.horizon = 'MEDIUM';
  else if (/long/.test(q)) filters.horizon = 'LONG';

  return { mode: 'FILTER', filters };
}
