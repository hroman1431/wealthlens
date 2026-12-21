// WealthLens — Data Loader (Sync-First Static JSON + Safe Demo Fallback)

async function fetchJsonSafe(path) {
  try {
    const res = await fetch(`${path}?v=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function loadMarketBundle() {
  const demo = await fetchJsonSafe('./data/market_demo.json');
  if (!demo) throw new Error('Could not load ./data/market_demo.json. Check repo path.');

  const live = await fetchJsonSafe('./data/market_live.json');
  const aiBriefs = await fetchJsonSafe('./data/ai_briefs.json');

  // Deep-clone demo baseline and overlay any verified live AMFI / macro updates
  const merged = structuredClone(demo);
  let hasLiveOverlay = false;

  if (live) {
    if (live.macro) {
      merged.macro = { ...merged.macro, ...live.macro, isDemo: false };
      hasLiveOverlay = true;
    }
    if (live.navs && typeof live.navs === 'object') {
      for (const mf of merged.mutualFunds) {
        const hit = live.navs[mf.symbol];
        if (hit && Number.isFinite(Number(hit.nav))) {
          mf.navInr = Number(hit.nav);
          mf.asOf = hit.date || mf.asOf;
          mf.sourceName = hit.sourceName || 'AMFI / MFapi.in';
          mf.isDemo = false;
          hasLiveOverlay = true;
        }
      }
    }
    if (Array.isArray(live.news) && live.news.length > 0) {
      merged.news = [...live.news, ...merged.news].slice(0, 12);
    }
  }

  const allAssets = [
    ...merged.stocks,
    ...merged.mutualFunds,
    ...merged.etfs,
    ...merged.bonds
  ];
  const assetMap = new Map(allAssets.map((a) => [a.id, a]));

  return {
    meta: { ...merged.meta, hasLiveOverlay, liveUpdatedAt: live?.updatedAt || null },
    macro: merged.macro,
    stocks: merged.stocks,
    mutualFunds: merged.mutualFunds,
    etfs: merged.etfs,
    bonds: merged.bonds,
    news: merged.news || [],
    demoTransactions: merged.demoTransactions || [],
    allAssets,
    assetMap,
    aiBriefs: aiBriefs?.briefs || {},
    aiMeta: aiBriefs?.meta || null
  };
}
