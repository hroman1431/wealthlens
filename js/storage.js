// WealthLens — Browser Local Storage, Backup/Restore & CSV Import

const STORAGE_KEY = 'wealthlens_state_v1';

export const DEFAULT_STATE = {
  theme: 'light',
  onboarded: false,
  profile: {
    name: 'Personal Investor',
    age: 30,
    monthlyIncomeInr: 120000,
    monthlyExpensesInr: 55000,
    emergencyFundInr: 250000, // Deliberately < 6m initially so warning is testable
    lumpsumInr: 200000,
    monthlySipInr: 25000,
    horizonYears: 10,
    riskProfile: 'MODERATE',
    marginalTaxSlabPct: 30,
    taxRegime: 'NEW'
  },
  goals: [
    { id: 'g1', name: 'Financial Independence / Retirement', targetInr: 30000000, currentInr: 1200000, targetYear: 2048 },
    { id: 'g2', name: 'Emergency Buffer (6+ Months)', targetInr: 350000, currentInr: 250000, targetYear: 2027 }
  ],
  transactions: [],
  alerts: [
    { id: 'a1', symbol: 'MON100', type: 'FUNDAMENTAL_RED_FLAG', label: 'Alert if ETF premium vs iNAV > 1.5%', triggered: true },
    { id: 'a2', symbol: 'FRSB2020T', type: 'RBI_AUCTION', label: 'FRSB coupon reset due Jan 1, 2027', triggered: true },
    { id: 'a3', symbol: '694GS2036', type: 'YTM_TARGET', label: 'Notify if 10Y G-Sec yield hits ≥ 7.50%', triggered: false }
  ],
  journal: []
};

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      profile: { ...DEFAULT_STATE.profile, ...(parsed.profile || {}) }
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function exportBackupJson(state) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wealthlens-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function parseCsvTransactions(csvText, allAssets) {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { imported: [], skipped: ['CSV needs a header row and at least 1 data row.'] };

  const header = lines[0].toLowerCase().split(',').map((h) => h.trim());
  const idx = (names) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const iSym = idx(['symbol', 'code', 'ticker', 'isin']);
  const iType = idx(['type', 'action', 'side']);
  const iDate = idx(['date']);
  const iQty = idx(['qty', 'quantity', 'units']);
  const iPrice = idx(['price', 'nav', 'rate']);
  const iFees = idx(['fee', 'tax', 'stt', 'charge']);

  if (iSym < 0 || iDate < 0 || iQty < 0 || iPrice < 0) {
    return { imported: [], skipped: ['Required headers: symbol, type, date, qty, price (optional: fees)'] };
  }

  const symMap = new Map(allAssets.map((a) => [String(a.symbol).toUpperCase(), a.id]));
  const imported = [];
  const skipped = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const sym = (cols[iSym] || '').toUpperCase();
    const assetId = symMap.get(sym);
    if (!assetId) {
      skipped.push(`Row ${i + 1}: Unknown symbol "${sym}"`);
      continue;
    }
    const qty = Number(cols[iQty]);
    const price = Number(cols[iPrice]);
    if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0) {
      skipped.push(`Row ${i + 1}: Invalid qty/price`);
      continue;
    }
    const rawType = (iType >= 0 ? cols[iType] : 'BUY').toUpperCase();
    const type = ['BUY', 'SELL', 'SIP', 'DIVIDEND', 'COUPON'].includes(rawType) ? rawType : 'BUY';
    imported.push({
      id: `csv_${Date.now()}_${i}`,
      assetId,
      type,
      date: cols[iDate].slice(0, 10),
      qty,
      price,
      fees: iFees >= 0 ? Number(cols[iFees] || 0) : 0
    });
  }
  return { imported, skipped };
}

export function logJournalEntry(state, entry) {
  state.journal.unshift({
    id: `j_${Date.now()}`,
    timestamp: new Date().toISOString(),
    ...entry
  });
  saveState(state);
}
