// WealthLens — Deterministic India Tax Engine (Tax Year 2026-27)
// Configurable rules kept here so future budgets need only a 1-block update.

export const TAX_YEAR = 'TY 2026-27';
export const CESS_PCT = 4.0;

export const TAX_RULES = {
  EQUITY_STT: {
    label: 'Listed Equity / Equity MF (STT paid)',
    stcgMonths: 12,
    stcgRatePct: 20.0,
    ltcgRatePct: 12.5,
    annualExemptionInr: 125000,
    note: 'STCG (≤12m): 20%. LTCG (>12m): 12.5% above ₹1.25L/yr exemption (+4% cess).'
  },
  GOLD_ETF: {
    label: 'Listed Gold / Non-Equity ETF',
    stcgMonths: 12,
    stcgRatePct: null, // Marginal slab rate
    ltcgRatePct: 12.5,
    annualExemptionInr: 0,
    note: 'STCG (≤12m): Slab rate. LTCG (>12m): 12.5%, no ₹1.25L exemption (+4% cess).'
  },
  DEBT_MF_POST_2023: {
    label: 'Debt / Liquid MF (post-Apr 2023)',
    stcgMonths: null, // Always slab
    stcgRatePct: null,
    ltcgRatePct: null,
    annualExemptionInr: 0,
    note: 'Gains always taxed at marginal income tax slab rate (+4% cess).'
  },
  LISTED_BOND: {
    label: 'G-Sec / T-Bill / SDL / FRSB',
    stcgMonths: 12,
    stcgRatePct: null, // T-Bills & coupon taxed at slab
    ltcgRatePct: 12.5, // Listed bond price gain >12m
    annualExemptionInr: 0,
    note: 'Coupon & T-Bill discount taxed at slab. Listed bond capital gain >12m: 12.5% (+4% cess).'
  },
  SGB_SECONDARY: {
    label: 'SGB (Secondary Market Buyer)',
    stcgMonths: 12,
    stcgRatePct: null,
    ltcgRatePct: 12.5,
    annualExemptionInr: 0,
    note: 'From Apr 1, 2026: 2.5% coupon at slab; capital gains taxable (12.5% LTCG >12m) even at maturity for exchange buyers.'
  }
};

export function effectiveRatePct(baseRatePct, cessPct = CESS_PCT) {
  return Number((baseRatePct * (1 + cessPct / 100)).toFixed(3));
}

// New Tax Regime slabs for TY 2026-27 (marginal rate estimate)
export function getNewRegimeSlabs() {
  return [
    { label: '0% (Up to ₹4L / rebate up to ₹12L)', value: 0 },
    { label: '5% (₹4L – ₹8L)', value: 5 },
    { label: '10% (₹8L – ₹12L)', value: 10 },
    { label: '15% (₹12L – ₹16L)', value: 15 },
    { label: '20% (₹16L – ₹20L)', value: 20 },
    { label: '25% (₹20L – ₹24L)', value: 25 },
    { label: '30% (Above ₹24L)', value: 30 }
  ];
}

export function daysBetween(startIso, endIso) {
  const a = Date.parse(startIso + (startIso.length === 10 ? 'T00:00:00Z' : ''));
  const b = Date.parse(endIso + (endIso.length === 10 ? 'T00:00:00Z' : ''));
  return Math.max(0, Math.round((b - a) / 86400000));
}

export function calcGainTax({ ruleKey, gainInr, holdingDays, slabPct = 30, remainingEqExemption = 125000 }) {
  const rule = TAX_RULES[ruleKey] || TAX_RULES.DEBT_MF_POST_2023;
  if (gainInr <= 0) {
    return {
      taxType: rule.stcgMonths === null ? 'SLAB' : holdingDays > 365 ? 'LTCG' : 'STCG',
      baseRatePct: 0,
      effectiveRatePct: 0,
      exemptionUsedInr: 0,
      taxableGainInr: 0,
      taxInr: 0,
      nextExemptionInr: remainingEqExemption
    };
  }

  const isLongTerm = rule.stcgMonths !== null && holdingDays > 365;
  let taxType = isLongTerm ? 'LTCG' : 'STCG';
  let baseRatePct = isLongTerm ? rule.ltcgRatePct : rule.stcgRatePct;
  if (rule.stcgMonths === null) taxType = 'SLAB';
  if (baseRatePct === null || baseRatePct === undefined) baseRatePct = slabPct;

  let exemptionUsedInr = 0;
  let nextExemptionInr = remainingEqExemption;
  if (ruleKey === 'EQUITY_STT' && isLongTerm && remainingEqExemption > 0) {
    exemptionUsedInr = Math.min(gainInr, remainingEqExemption);
    nextExemptionInr = remainingEqExemption - exemptionUsedInr;
  }

  const taxableGainInr = Math.max(0, gainInr - exemptionUsedInr);
  const effRate = effectiveRatePct(baseRatePct);
  const taxInr = (taxableGainInr * effRate) / 100;

  return {
    taxType,
    baseRatePct,
    effectiveRatePct: effRate,
    exemptionUsedInr,
    taxableGainInr,
    taxInr,
    nextExemptionInr
  };
}

export function calcPostTaxBondYield(bond, slabPct = 30, cpiPct = 6.17) {
  const effSlab = effectiveRatePct(slabPct) / 100;
  const effLtcg = effectiveRatePct(12.5) / 100;

  // SGB tracks gold price + 2.5% coupon; yield shown is coupon only + tax note
  if (bond.instrumentType === 'SGB') {
    const postTaxCoupon = bond.couponRatePct * (1 - effSlab);
    return {
      preTaxYieldPct: bond.couponRatePct,
      postTaxYieldPct: postTaxCoupon,
      realYieldPct: postTaxCoupon - cpiPct,
      fdEquivalentPreTaxPct: postTaxCoupon / Math.max(0.01, 1 - effSlab),
      taxNote: `Coupon taxed at ${slabPct}%+cess. Exchange buyers also pay ${(effLtcg * 100).toFixed(2)}% LTCG on gold price gains (>12m).`
    };
  }

  // Conservative treatment: coupon & T-Bill discount taxed at slab rate
  const preTax = Number(bond.ytmPct || bond.couponRatePct || 0);
  const postTax = preTax * (1 - effSlab);
  const realYield = postTax - cpiPct;
  const fdEq = postTax / Math.max(0.01, 1 - effSlab);

  return {
    preTaxYieldPct: preTax,
    postTaxYieldPct: postTax,
    realYieldPct: realYield,
    fdEquivalentPreTaxPct: fdEq,
    taxNote: `Assumes ${slabPct}% slab + 4% cess (${(effSlab * 100).toFixed(2)}% eff.). Pre-tax Bank FD eq: ${fdEq.toFixed(2)}%.`
  };
}

// Deterministic FIFO lot engine for holdings, unrealized P&L, STCG/LTCG split
export function computeHoldingsFifo(transactions, assetMap, asOfDate, slabPct = 30) {
  const sorted = [...transactions].sort((a, b) => a.date.localeCompare(b.date));
  const lotsByAsset = new Map();
  let realizedPnlInr = 0;
  let incomeInr = 0;

  for (const txn of sorted) {
    const asset = assetMap.get(txn.assetId);
    if (!asset) continue;
    if (!lotsByAsset.has(txn.assetId)) lotsByAsset.set(txn.assetId, []);
    const lots = lotsByAsset.get(txn.assetId);
    const qty = Number(txn.qty || 0);
    const price = Number(txn.price || 0);
    const fees = Number(txn.fees || 0);

    if (txn.type === 'BUY' || txn.type === 'SIP') {
      lots.push({ date: txn.date, qty, unitCost: qty > 0 ? (qty * price + fees) / qty : price });
    } else if (txn.type === 'SELL') {
      let rem = qty;
      while (rem > 0 && lots.length > 0) {
        const lot = lots[0];
        const take = Math.min(rem, lot.qty);
        realizedPnlInr += take * (price - lot.unitCost);
        lot.qty -= take;
        rem -= take;
        if (lot.qty <= 1e-8) lots.shift();
      }
      realizedPnlInr -= fees;
    } else if (txn.type === 'DIVIDEND' || txn.type === 'COUPON') {
      incomeInr += price * (qty || 1);
    }
  }

  let remainingEqExemption = 125000;
  const holdings = [];

  for (const [assetId, lots] of lotsByAsset.entries()) {
    const asset = assetMap.get(assetId);
    const totalQty = lots.reduce((s, l) => s + l.qty, 0);
    if (!asset || totalQty <= 1e-6) continue;

    const currentPrice = Number(asset.priceInr ?? asset.navInr ?? asset.marketPriceInr ?? asset.cleanPriceInr ?? 0);
    const invested = lots.reduce((s, l) => s + l.qty * l.unitCost, 0);
    const currentValue = totalQty * currentPrice;
    const unrealizedPnl = currentValue - invested;

    let stcgValue = 0;
    let ltcgValue = 0;
    let estExitTax = 0;
    let minDaysToLtcg = null;

    for (const lot of lots) {
      const days = daysBetween(lot.date, asOfDate);
      const lotGain = lot.qty * (currentPrice - lot.unitCost);
      const t = calcGainTax({
        ruleKey: asset.taxRuleKey,
        gainInr: lotGain,
        holdingDays: days,
        slabPct,
        remainingEqExemption
      });
      remainingEqExemption = t.nextExemptionInr;
      estExitTax += t.taxInr;
      if (t.taxType === 'LTCG') ltcgValue += Math.max(0, lotGain);
      else stcgValue += lotGain;

      const rule = TAX_RULES[asset.taxRuleKey];
      if (rule?.stcgMonths === 12 && days <= 365) {
        const dLeft = 366 - days;
        if (minDaysToLtcg === null || dLeft < minDaysToLtcg) minDaysToLtcg = dLeft;
      }
    }

    holdings.push({
      assetId,
      asset,
      qty: totalQty,
      avgCost: invested / totalQty,
      currentPrice,
      invested,
      currentValue,
      unrealizedPnl,
      returnPct: invested > 0 ? (unrealizedPnl / invested) * 100 : 0,
      stcgValue,
      ltcgValue,
      estExitTax,
      minDaysToLtcg,
      oldestDate: lots[0]?.date || asOfDate
    });
  }

  return { holdings, realizedPnlInr, incomeInr };
}
