// WealthLens — Plain-English Translator & Beginner Money Dictionary

export const TAG_SIMPLE = {
  RESEARCH_ACCUMULATE: { label: 'Worth Studying', cls: 'badge-green', hint: 'Good quality and sensible price to study closely.' },
  SIP_CANDIDATE: { label: 'Good for Monthly Plan', cls: 'badge-green', hint: 'Solid track record for steady monthly investing (SIP).' },
  HOLD: { label: 'Okay to Keep', cls: 'badge-blue', hint: 'Decent overall — no rush to buy extra or panic-sell.' },
  WATCHLIST: { label: 'Wait & Watch', cls: 'badge-amber', hint: 'Wait for a better price, lower risk, or clearer trend.' },
  AVOID_HIGH_RISK: { label: 'Avoid for Now', cls: 'badge-red', hint: 'Red flags triggered (high risk, debt, or overpriced).' }
};

export function friendlyTag(tag) {
  return TAG_SIMPLE[tag] || TAG_SIMPLE.WATCHLIST;
}

// Plain-English macro cards: "What does this mean for a normal person?"
export function explainMacroItems(m) {
  return [
    {
      title: 'RBI Loan Rate',
      code: 'Repo Rate',
      value: `${m.rbiRepoRatePct.toFixed(2)}%`,
      pill: m.rbiRepoRatePct >= 6 ? { text: 'High / Tight', cls: 'badge-amber' } : { text: 'Normal', cls: 'badge-green' },
      meaning: m.rbiRepoRatePct >= 6
        ? 'Loans stay costly, so Govt T-Bills/FDs pay more while big stock jumps can slow down.'
        : 'Cheaper loans generally help companies grow and support stock prices.'
    },
    {
      title: 'Price Rise Speed',
      code: 'Inflation / CPI',
      value: `${m.indiaCpiYoyPct.toFixed(2)}%`,
      pill: m.indiaCpiYoyPct > 6 ? { text: 'Above Comfort', cls: 'badge-red' } : { text: 'Comfortable', cls: 'badge-green' },
      meaning: `Everyday things cost ~${m.indiaCpiYoyPct.toFixed(1)}% more than last year. After tax, your savings must beat this to truly grow.`
    },
    {
      title: '10-Yr Govt Bond Pay',
      code: '10Y G-Sec',
      value: `${m.india10yGsecYieldPct.toFixed(2)}%`,
      pill: { text: 'Safe Benchmark', cls: 'badge-blue' },
      meaning: `India's government pays ~${m.india10yGsecYieldPct.toFixed(2)}%/yr (before tax) for 10 yrs vs typical 1-yr bank FD at ${m.bankFd1yBenchmarkPct.toFixed(2)}%.`
    },
    {
      title: '1 US Dollar in ₹',
      code: 'USD / INR',
      value: `₹${Number(m.usdInr).toFixed(2)}`,
      pill: Number(m.usdInr) > 87 ? { text: 'Weak Rupee', cls: 'badge-amber' } : { text: 'Steady', cls: 'badge-muted' },
      meaning: 'When ₹ gets weaker, Indian IT exporters earn more in ₹, but oil & foreign goods get pricier.'
    },
    {
      title: 'Big 50 Stock Market',
      code: 'Nifty 50 P/E',
      value: `${m.nifty50Level.toLocaleString('en-IN')}`,
      pill: m.nifty50Pe > 23 ? { text: 'Slightly Pricey', cls: 'badge-amber' } : { text: 'Fair Zone', cls: 'badge-green' },
      meaning: `Investors pay ₹${m.nifty50Pe} for every ₹1 of yearly profit (historically ~20–22 is normal).`
    },
    {
      title: 'Gold Price (1 gram)',
      code: '24K Ref',
      value: `₹${Math.round(m.goldInrPerGram).toLocaleString('en-IN')}`,
      pill: { text: 'Safety Hedge', cls: 'badge-blue' },
      meaning: 'Gold often holds up well when inflation rises or stock markets fall sharply.'
    }
  ];
}

// 1-line human summary shown right inside Discover & Today cards
export function explainAssetSimple(a, s, macro, slabPct) {
  if (a.assetClass === 'STOCK') {
    if (a.promoterPledgePct > 10) return 'Warning: owners have pledged a large chunk of shares for loans.';
    if (a.pe <= a.pe5yMedian && a.rocePct >= 18) return 'Earns strong profits and trades cheaper than its usual past price.';
    if (a.pe > a.pe5yMedian * 1.25) return 'Good company, but current price looks expensive compared to past years.';
    return `Large/mid business earning ${a.roePct}% profit on its money; price is near usual range.`;
  }
  if (a.assetClass === 'MUTUAL_FUND') {
    if (a.category.toLowerCase().includes('debt')) return 'Steady, lower-ups-and-downs fund meant for short/medium cash parking.';
    return `Experts invest in many companies for you. Yearly fee is just ₹${(a.expenseRatioPct * 10).toFixed(0)} per ₹1,000 invested.`;
  }
  if (a.assetClass === 'ETF') {
    const prem = a.inavInr > 0 ? ((a.marketPriceInr - a.inavInr) / a.inavInr) * 100 : 0;
    if (prem >= 1.5) return `Careful! Trading ${prem.toFixed(1)}% ABOVE its real value — wait before buying.`;
    if (a.category.toLowerCase().includes('gold')) return 'Easy digital way to hold gold without locker or making charges.';
    return `Low-cost basket tracking ${a.underlyingIndex} at nearly exact real value.`;
  }
  const eff = 1 - (slabPct * 1.04) / 100;
  const postTax = a.ytmPct * eff;
  if (a.instrumentType === 'SGB') return 'Follows gold price + pays 2.5%/yr extra (note: secondary buyers pay tax on gains).';
  if (a.instrumentType === 'FRSB') return `Govt bond whose interest resets every 6 months (currently ${a.couponRatePct}% before tax).`;
  if (a.instrumentType === 'T_BILL') return `Super-safe short govt IOU (under 1 yr): pays ~${postTax.toFixed(1)}% after tax if held to end.`;
  return `Govt-backed bond paying ~${postTax.toFixed(1)}% after tax if kept until maturity (${a.maturityDate}).`;
}

// Human-friendly metric grid for the Research Brief popup
export function explainMetricRows(a, macro, slabPct) {
  if (a.assetClass === 'STOCK') {
    const cheap = a.pe <= a.pe5yMedian;
    return [
      { label: 'Price vs Yearly Profit (P/E)', val: `${a.pe}x`, badge: cheap ? 'Fair/Cheap' : 'Pricey', cls: cheap ? 'badge-green' : 'badge-amber', help: `Its 5-year normal is ${a.pe5yMedian}x. Lower usually means you pay less per ₹1 of profit.` },
      { label: 'Profit Power (ROCE)', val: `${a.rocePct}%`, badge: a.rocePct >= 18 ? 'Strong' : 'Average', cls: a.rocePct >= 18 ? 'badge-green' : 'badge-amber', help: 'How much profit the company generates from every ₹100 tied up in the business. Above 18% is healthy.' },
      { label: 'Loan Burden (Debt/Equity)', val: `${a.debtToEquity}`, badge: a.debtToEquity <= 0.5 ? 'Low Debt' : 'High Debt', cls: a.debtToEquity <= 0.5 ? 'badge-green' : 'badge-red', help: 'Zero means virtually debt-free. High debt gets risky when RBI keeps loan rates high.' },
      { label: 'Owner Shares Pledged', val: `${a.promoterPledgePct}%`, badge: a.promoterPledgePct === 0 ? 'Clean' : 'Watch', cls: a.promoterPledgePct === 0 ? 'badge-green' : 'badge-red', help: 'Whether founders used their shares as loan collateral. 0% is safest.' },
      { label: 'Short-Term Trend (RSI)', val: `${a.rsi14}`, badge: a.rsi14 > 68 ? 'Hot / Rushed' : a.rsi14 < 38 ? 'Weak' : 'Calm', cls: a.rsi14 > 68 ? 'badge-amber' : 'badge-blue', help: 'Under 35 = beaten down; over 70 = rushed buying; 40–65 = steady zone.' },
      { label: 'Est. Fair Price Range', val: `₹${a.intrinsicLow}–₹${a.intrinsicHigh}`, badge: a.priceInr <= a.intrinsicHigh ? 'In Range' : 'Above Range', cls: a.priceInr <= a.intrinsicHigh ? 'badge-green' : 'badge-amber', help: `Rough estimate based on sample numbers (current price: ₹${a.priceInr}).` }
    ];
  }
  if (a.assetClass === 'MUTUAL_FUND') {
    return [
      { label: 'Typical 5-Yr Yearly Return', val: `${a.rolling5y}%/yr`, badge: 'History ≠ Promise', cls: 'badge-blue', help: 'Median yearly return across past 5-year windows — smoother & fairer than checking just 1 lucky year.' },
      { label: 'Yearly Management Fee (TER)', val: `${a.expenseRatioPct}%`, badge: a.expenseRatioPct < 0.7 ? 'Low Fee' : 'Moderate', cls: a.expenseRatioPct < 0.7 ? 'badge-green' : 'badge-amber', help: `Taken silently from returns: about ₹${(a.expenseRatioPct * 10).toFixed(0)}/yr for every ₹1,000 invested. Direct-Growth is cheapest.` },
      { label: 'Worst Past Fall (Drawdown)', val: `${a.maxDrawdownPct}%`, badge: a.maxDrawdownPct < -20 ? 'Bumpy Ride' : 'Calmer', cls: a.maxDrawdownPct < -20 ? 'badge-amber' : 'badge-green', help: 'How badly it fell during a rough market period. Ask yourself if you could stay calm during that drop.' },
      { label: 'Return vs Risk Score (Sharpe)', val: `${a.sharpe}`, badge: a.sharpe >= 1 ? 'Good Balance' : 'Average', cls: a.sharpe >= 1 ? 'badge-green' : 'badge-muted', help: 'Higher means it gave more reward for every unit of stomach-churning ups & downs.' },
      { label: 'Manager Experience', val: `${a.managerTenureYrs} yrs`, badge: 'Stable', cls: 'badge-blue', help: `${a.managerName} has handled this fund for ${a.managerTenureYrs} years.` }
    ];
  }
  if (a.assetClass === 'ETF') {
    const prem = a.inavInr > 0 ? ((a.marketPriceInr - a.inavInr) / a.inavInr) * 100 : 0;
    return [
      { label: 'Price vs Real Worth (iNAV)', val: `₹${a.marketPriceInr} vs ₹${a.inavInr}`, badge: Math.abs(prem) >= 1.5 ? `${prem > 0 ? '+' : ''}${prem.toFixed(1)}% Gap!` : 'Fair Price', cls: Math.abs(prem) >= 1.5 ? 'badge-red' : 'badge-green', help: 'Real worth inside the basket is iNAV. Never pay way above iNAV — you lose that extra money instantly.' },
      { label: 'Copy Accuracy (Tracking Error)', val: `${a.trackingErrorPct}%`, badge: a.trackingErrorPct < 0.25 ? 'Very Close' : 'Looser', cls: a.trackingErrorPct < 0.25 ? 'badge-green' : 'badge-amber', help: 'How closely it copies its index. Closer to 0% is better.' },
      { label: 'Yearly Fee (TER)', val: `${a.expenseRatioPct}%`, badge: 'Direct Cost', cls: 'badge-blue', help: `Roughly ₹${(a.expenseRatioPct * 10).toFixed(0)}/yr per ₹1,000 invested.` },
      { label: 'Ease of Buying/Selling', val: `${a.bidAskSpreadBps} bps gap`, badge: a.bidAskSpreadBps <= 10 ? 'Very Easy' : 'Use Limit Order', cls: a.bidAskSpreadBps <= 10 ? 'badge-green' : 'badge-amber', help: 'Tiny gap between buyer & seller price means less hidden cost when trading.' }
    ];
  }
  const eff = 1 - (slabPct * 1.04) / 100;
  const postTax = a.ytmPct * eff;
  const real = postTax - macro.indiaCpiYoyPct;
  return [
    { label: 'Yearly Return Before Tax (YTM)', val: `${a.ytmPct.toFixed(2)}%`, badge: a.sovereignBacked ? 'Govt-Backed' : 'Market', cls: 'badge-blue', help: `What you earn per year if kept until maturity (${a.maturityDate || 'end'}).` },
    { label: `What You Keep After ${slabPct}% Tax`, val: `${postTax.toFixed(2)}%/yr`, badge: real >= 0 ? 'Beats Inflation' : 'Below Inflation', cls: real >= 0 ? 'badge-green' : 'badge-amber', help: `After paying income tax on interest. Compared to price rise of ${macro.indiaCpiYoyPct}%, real gain is ${real.toFixed(2)}%/yr.` },
    { label: 'If Interest Rates Jump 1%', val: `~${(-a.modifiedDuration).toFixed(1)}% temp swing`, badge: a.modifiedDuration < 2 ? 'Low Swing' : 'High Swing', cls: a.modifiedDuration < 2 ? 'badge-green' : 'badge-amber', help: 'Matters ONLY if you sell early! Hold till maturity and govt still pays full face value.' },
    { label: 'Who Backs It?', val: a.issuer, badge: a.heldToMaturityAssured ? 'Assured at Maturity' : 'Rules Apply', cls: 'badge-green', help: a.instrumentType === 'SGB' ? 'Note: Buyers on the stock exchange pay 12.5% tax on gold price gains even at maturity (since Apr 2026).' : 'Central/State governments have lowest default risk in India.' }
  ];
}

export const GLOSSARY = [
  ['Stock / Share', 'Buying a tiny piece of a real company. Value rises if the company grows profits — can drop sharply in bad years.'],
  ['Mutual Fund (MF)', 'A shared pot of money run by experts who buy 30–60 stocks or bonds for you. Always look for "Direct–Growth" for lowest fees.'],
  ['SIP', 'Automatic monthly investing of a fixed ₹ amount. Helps you buy more units when markets are cheap and less when pricey.'],
  ['ETF', 'Works like a mutual fund, but you buy/sell it live on the stock exchange like a share. Always check real worth (iNAV) first!'],
  ['Govt Bond / G-Sec / T-Bill', 'Lending money to the Indian government in return for interest. T-Bills are short (under 1 yr); G-Secs are longer (5–30 yrs).'],
  ['FRSB (Floating Bond)', 'An RBI savings bond whose interest rate changes every 6 months instead of staying fixed forever.'],
  ['Repo Rate (RBI)', 'The rate RBI charges banks to borrow money. Higher repo rate = costlier loans, slightly higher FD/T-Bill returns.'],
  ['Inflation (CPI)', 'How fast prices of food, fuel, and everyday living rise every year. Your investments need to beat this to grow real wealth.'],
  ['P/E Ratio', 'How many rupees investors pay for ₹1 of a company’s yearly profit. Compare it to its own 5-year average — lower is cheaper.'],
  ['ROCE / ROE', 'How well a company turns money into profits. Above 15–18% steadily usually signals a healthy business.'],
  ['Expense Ratio', 'Small yearly fee charged by a Mutual Fund/ETF. Even 1% extra fee quietly eats lakhs over 15–20 years!'],
  ['iNAV', 'The actual live value inside an ETF. If market price is way above iNAV, you are overpaying.'],
  ['XIRR', 'Your TRUE yearly profit % when you invest on different dates (like monthly SIPs). Much more honest than simple % gain.'],
  ['STCG vs LTCG Tax', 'Short-Term vs Long-Term Capital Gains tax. In India (TY 2026-27), holding listed stocks/equity MFs over 12 months cuts tax from 20% to 12.5% (plus ₹1.25L/yr tax-free!).'],
  ['Emergency Fund', 'Cash for 6+ months of living expenses kept safe (bank FD / T-Bill / Liquid Fund) so you never sell stocks at a loss during an emergency.']
];
export const NEWS_ACTION_META = {
  STAY_CALM: { label: 'Stay Calm', cls: 'badge-blue' },
  STUDY_OPPORTUNITY: { label: 'Study Opportunity', cls: 'badge-green' },
  REVIEW_RISK: { label: 'Check Risk', cls: 'badge-red' },
  REBALANCE_CHECK: { label: 'Balance Check', cls: 'badge-amber' },
  LOCK_SAFETY: { label: 'Lock Safety', cls: 'badge-green' }
};

export const HORIZON_META = {
  SHORT_TERM_NOISE: { label: 'Short-Term Noise', cls: 'badge-muted' },
  MEDIUM_TERM_TREND: { label: 'Medium Trend', cls: 'badge-blue' },
  LONG_TERM_SHIFT: { label: 'Long-Term Shift', cls: 'badge-amber' }
};

export function newsKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 60);
}

// Instant rule-based playbook (used before AI sync finishes or as safety fallback)
export function buildNewsPlaybook(item, aiInsightsMap, allAssets) {
  const ai = aiInsightsMap?.[newsKey(item.title)];
  if (ai) return { ...ai, isAi: true };

  const t = `${item.title || ''} ${item.summary || ''}`.toLowerCase();
  const findSyms = (arr) => arr.filter((sym) => allAssets.some((a) => a.symbol === sym));

  if (/repo|rbi|rate hike|tighten|monetary policy/.test(t)) {
    return {
      isAi: false, actionType: 'LOCK_SAFETY', horizonImpact: 'MEDIUM_TERM_TREND',
      whyItMatters: 'Interest rate changes affect your loan EMIs, FD/Govt Bond payouts, and how fast stock prices move.',
      suggestedSteps: [
        'For cash needed within 1 year, compare short Govt T-Bills (91D/364D) or Liquid Funds against bank FDs after tax.',
        'Avoid rushing into very long fixed bonds (10+ yrs) if you might need to sell them before maturity.',
        'Keep long-term monthly equity SIPs running normally — rate cycles eventually turn.'
      ],
      trapToAvoid: 'Stopping long-term SIPs out of fear or locking all spare cash into one long fixed rate.',
      whoShouldIgnore: 'Anyone investing calmly for 7+ years who already holds 6+ months of emergency cash.',
      affectedAreas: ['Govt Bonds', 'FDs', 'Stocks'],
      linkedSymbols: findSyms(['91DTB-2027', '364DTB-2027', 'FRSB2020T'])
    };
  }
  if (/inflation|cpi|food price|crude|oil/.test(t)) {
    return {
      isAi: false, actionType: 'REBALANCE_CHECK', horizonImpact: 'MEDIUM_TERM_TREND',
      whyItMatters: 'Faster price rises shrink the real value of idle bank cash and FDs after tax.',
      suggestedSteps: [
        'Compare what your FD/savings pays AFTER tax against current inflation so you see your real return.',
        'Review whether you hold a small gold cushion (5–10%) and quality equity funds for long-term goals.',
        'Keep everyday essentials and emergency cash separate from growth investments.'
      ],
      trapToAvoid: 'Putting 100% of money into high-risk stocks just to chase higher returns quickly.',
      whoShouldIgnore: 'Short-term cash meant for bills/emergencies over the next 6–12 months.',
      affectedAreas: ['Savings / FD', 'Gold', 'Mutual Funds'],
      linkedSymbols: findSyms(['GOLDBEES', 'FRSB2020T', '122639'])
    };
  }
  if (/inav|premium|etf/.test(t)) {
    return {
      isAi: false, actionType: 'REVIEW_RISK', horizonImpact: 'SHORT_TERM_NOISE',
      whyItMatters: 'Paying above an ETF’s real basket value (iNAV) causes an instant hidden loss.',
      suggestedSteps: [
        'Always compare live Market Price vs iNAV before placing any ETF order.',
        'Use Limit Orders instead of Market Orders so you control the exact price paid.',
        'Wait or consider a regular Direct-Growth Index/International mutual fund alternative if premiums stay wide.'
      ],
      trapToAvoid: 'Buying an ETF blindly on a trending headline without checking its iNAV gap.',
      whoShouldIgnore: 'Investors using regular Direct-Growth mutual funds (bought at end-of-day real NAV).',
      affectedAreas: ['ETFs'],
      linkedSymbols: findSyms(['MON100', 'NIFTYBEES', 'GOLDBEES'])
    };
  }
  if (/crash|fall|drop|plunge|selloff|correction/.test(t)) {
    return {
      isAi: false, actionType: 'STAY_CALM', horizonImpact: 'SHORT_TERM_NOISE',
      whyItMatters: 'Sharp market drops feel scary, but they are normal parts of long-term equity investing.',
      suggestedSteps: [
        'Check your 6-month emergency fund first — do NOT sell long-term shares for urgent bills.',
        'If your monthly SIP is running, letting it buy extra units at lower prices is usually calmer than timing the bottom.',
        'Spread any extra cash across several weeks (staggered buying) instead of betting all on one day.'
      ],
      trapToAvoid: 'Panic-selling healthy funds at a loss, or putting emergency money into a falling stock.',
      whoShouldIgnore: 'Money you already parked safely in Govt T-Bills or Liquid Funds.',
      affectedAreas: ['Stocks', 'Mutual Funds'],
      linkedSymbols: findSyms(['120716', '122639'])
    };
  }
  if (/frsb|bond|g-?sec|t-?bill|yield|auction/.test(t)) {
    return {
      isAi: false, actionType: 'LOCK_SAFETY', horizonImpact: 'MEDIUM_TERM_TREND',
      whyItMatters: 'Government bond resets and auctions decide what safe, sovereign-backed cash can earn.',
      suggestedSteps: [
        'Check your post-tax return (not just the headline coupon %) inside the Bond card.',
        'Split lump sums across different end dates (bond ladder) so some cash returns periodically.',
        'Remember floating bonds like FRSB adjust rates every 6 months — check lock-in rules before buying.'
      ],
      trapToAvoid: 'Ignoring taxes on bond interest or locking money needed within 1–2 years.',
      whoShouldIgnore: 'High-growth equity money meant to compound untouched for 10+ years.',
      affectedAreas: ['Govt Bonds'],
      linkedSymbols: findSyms(['FRSB2020T', '694GS2036', '364DTB-2027'])
    };
  }
  return {
    isAi: false, actionType: 'STUDY_OPPORTUNITY', horizonImpact: 'SHORT_TERM_NOISE',
    whyItMatters: 'Read whether this changes a company’s real multi-year profits — most daily headlines are short-term noise.',
    suggestedSteps: [
      'Before buying or selling, open the matching item in Discover to check its score, price vs past normal, and debt.',
      'Check if you already own that company inside your Mutual Funds (use the Overlap Checker in My Money).',
      'Write a 1-line note in your Decision Diary explaining why you acted — or why you wisely waited.'
    ],
    trapToAvoid: 'Reacting fast to a single headline before checking valuation, debt, or your overall goal.',
    whoShouldIgnore: 'Most long-term index/SIP investors whose portfolio is already diversified.',
    affectedAreas: ['Stocks', 'Mutual Funds'],
    linkedSymbols: findSyms(item.symbol && item.symbol !== 'MACRO' ? [item.symbol] : ['122639', '120716'])
  };
}
