/**
 * Pure analytical, filtering, sorting, cluster-detection, and CSV export
 * utilities for SEC EDGAR Form 4 insider trading datasets.
 * Works seamlessly in both browser ES modules and Node.js test runners.
 */

export const TRANSACTION_CODES = {
  P: { label: 'Open-Market Purchase', badge: 'BUY', tone: 'buy' },
  S: { label: 'Open-Market Sale', badge: 'SELL', tone: 'sell' },
  M: { label: 'Option Exercise', badge: 'EXERCISE', tone: 'neutral' },
  A: { label: 'Grant / Award', badge: 'AWARD', tone: 'neutral' },
  F: { label: 'Tax Withholding', badge: 'TAX', tone: 'muted' },
  G: { label: 'Bona Fide Gift', badge: 'GIFT', tone: 'muted' },
  D: { label: 'Disposition to Issuer', badge: 'DISP', tone: 'muted' },
  C: { label: 'Derivative Conversion', badge: 'CONV', tone: 'neutral' },
  J: { label: 'Other Acq / Disp', badge: 'OTHER', tone: 'muted' },
};

const INVALID_TICKERS = new Set(['', 'NONE', 'N/A', 'NA', 'NULL', '-']);

/**
 * Return display metadata for a SEC Form 4 transaction code.
 * @param {string} code
 */
export function getTransactionCodeMeta(code) {
  const normalized = String(code || '').trim().toUpperCase();
  return (
    TRANSACTION_CODES[normalized] || {
      label: normalized ? `Form 4 Code ${normalized}` : 'Unknown',
      badge: normalized || '?',
      tone: 'muted',
    }
  );
}

/**
 * Determine whether a transaction matches an executive / officer role.
 * @param {Record<string, any>} tx
 */
export function isCSuiteOrOfficer(tx) {
  if (!tx) return false;
  if (tx.isOfficer === true) return true;
  const title = String(tx.officerTitle || tx.roleSummary || '').toLowerCase();
  return /\b(ceo|cfo|coo|cto|cmo|cso|cio|chief|president|officer|evp|svp|vp|counsel|treasurer|controller)\b/.test(
    title,
  );
}

/**
 * Filter Form 4 transactions by search query, code, role, minimum USD, and 10b5-1 toggle.
 * @param {Array<Record<string, any>>} transactions
 * @param {Record<string, any>} [filters]
 */
export function filterTransactions(transactions, filters = {}) {
  const list = Array.isArray(transactions) ? transactions : [];
  const search = String(filters.search || '').trim().toLowerCase();
  const code = String(filters.transactionCode || 'ALL').trim().toUpperCase();
  const role = String(filters.role || 'ALL').trim().toUpperCase();
  const minUsd = Number(filters.minUsd || 0);
  const exclude10b51 = Boolean(filters.exclude10b51);

  return list.filter((tx) => {
    if (!tx || typeof tx !== 'object') return false;

    if (code && code !== 'ALL') {
      if (String(tx.transactionCode || '').trim().toUpperCase() !== code) {
        return false;
      }
    }

    if (role === 'OFFICER' && !isCSuiteOrOfficer(tx)) {
      return false;
    }
    if (role === 'DIRECTOR' && tx.isDirector !== true) {
      return false;
    }
    if (role === 'TEN_PERCENT' && tx.isTenPercentOwner !== true) {
      return false;
    }

    if (minUsd > 0) {
      const valueUsd = Number(tx.totalValueUsd || 0);
      if (!Number.isFinite(valueUsd) || valueUsd < minUsd) {
        return false;
      }
    }

    if (exclude10b51 && tx.isRule10b51Plan === true) {
      return false;
    }

    if (search) {
      const haystack = [
        tx.ticker,
        tx.issuerName,
        tx.insiderName,
        tx.officerTitle,
        tx.roleSummary,
        tx.accessionNumber,
        tx.issuerCik,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Sort Form 4 transactions deterministically across numeric, date, and text fields.
 * @param {Array<Record<string, any>>} transactions
 * @param {string} [sortBy]
 * @param {'asc' | 'desc'} [sortDir]
 */
export function sortTransactions(transactions, sortBy = 'filingDate', sortDir = 'desc') {
  const list = Array.isArray(transactions) ? [...transactions] : [];
  const direction = sortDir === 'asc' ? 1 : -1;
  const numericFields = new Set(['shares', 'pricePerShare', 'totalValueUsd', 'sharesOwnedAfter']);

  list.sort((a, b) => {
    if (numericFields.has(sortBy)) {
      const numA = a?.[sortBy] == null ? -Infinity : Number(a[sortBy]);
      const numB = b?.[sortBy] == null ? -Infinity : Number(b[sortBy]);
      const safeA = Number.isFinite(numA) ? numA : -Infinity;
      const safeB = Number.isFinite(numB) ? numB : -Infinity;
      if (safeA !== safeB) {
        return (safeA - safeB) * direction;
      }
    } else {
      const strA = String(a?.[sortBy] ?? '').toUpperCase();
      const strB = String(b?.[sortBy] ?? '').toUpperCase();
      if (strA !== strB) {
        return strA.localeCompare(strB) * direction;
      }
    }

    const valA = Number(a?.totalValueUsd || 0);
    const valB = Number(b?.totalValueUsd || 0);
    if (valA !== valB) {
      return valB - valA;
    }
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });

  return list;
}

/**
 * Detect cluster buys where >= minDistinctInsiders distinct insiders executed
 * open-market purchases ('P') in the same issuer.
 * @param {Array<Record<string, any>>} transactions
 * @param {number} [minDistinctInsiders]
 */
export function detectClusterBuys(transactions, minDistinctInsiders = 2) {
  const list = Array.isArray(transactions) ? transactions : [];
  const groups = new Map();

  for (const tx of list) {
    if (!tx || String(tx.transactionCode || '').toUpperCase() !== 'P') {
      continue;
    }
    const rawTicker = String(tx.ticker || '').trim().toUpperCase();
    const issuerCik = String(tx.issuerCik || '').trim();
    const groupKey = !INVALID_TICKERS.has(rawTicker) ? rawTicker : `CIK:${issuerCik}`;
    if (!groupKey || groupKey === 'CIK:') {
      continue;
    }

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        ticker: !INVALID_TICKERS.has(rawTicker) ? rawTicker : 'N/A',
        issuerName: tx.issuerName || '',
        issuerCik,
        insiderMap: new Map(),
        transactionCount: 0,
        totalShares: 0,
        totalValueUsd: 0,
        latestDate: '',
      });
    }

    const group = groups.get(groupKey);
    if (!group.issuerName && tx.issuerName) {
      group.issuerName = tx.issuerName;
    }

    const insiderKey = String(tx.insiderCik || tx.insiderName || '').trim().toUpperCase();
    if (insiderKey && !group.insiderMap.has(insiderKey)) {
      group.insiderMap.set(insiderKey, {
        insiderName: tx.insiderName || 'Unknown Insider',
        roleSummary: tx.roleSummary || 'Insider',
      });
    }

    group.transactionCount += 1;
    group.totalShares += Number(tx.shares || 0);
    group.totalValueUsd += Number(tx.totalValueUsd || 0);
    const txDate = String(tx.transactionDate || tx.filingDate || '');
    if (txDate > group.latestDate) {
      group.latestDate = txDate;
    }
  }

  const clusters = [];
  for (const group of groups.values()) {
    if (group.insiderMap.size >= minDistinctInsiders) {
      clusters.push({
        ticker: group.ticker,
        issuerName: group.issuerName,
        issuerCik: group.issuerCik,
        distinctInsidersCount: group.insiderMap.size,
        insiders: Array.from(group.insiderMap.values()),
        transactionCount: group.transactionCount,
        totalShares: Number(group.totalShares.toFixed(4)),
        totalValueUsd: Number(group.totalValueUsd.toFixed(2)),
        latestDate: group.latestDate,
      });
    }
  }

  clusters.sort((a, b) => {
    if (b.distinctInsidersCount !== a.distinctInsidersCount) {
      return b.distinctInsidersCount - a.distinctInsidersCount;
    }
    return b.totalValueUsd - a.totalValueUsd;
  });

  return clusters;
}

/**
 * Compute summary KPI metrics over any array of Form 4 transactions.
 * @param {Array<Record<string, any>>} transactions
 */
export function computeDashboardMetrics(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  let openMarketBuysCount = 0;
  let openMarketBuysUsd = 0;
  let openMarketSellsCount = 0;
  let openMarketSellsUsd = 0;
  let rule10b51Count = 0;
  let latestFilingDate = '';
  const issuers = new Set();

  for (const tx of list) {
    if (!tx) continue;
    const code = String(tx.transactionCode || '').toUpperCase();
    const val = Number(tx.totalValueUsd || 0);
    const safeVal = Number.isFinite(val) ? val : 0;

    if (code === 'P') {
      openMarketBuysCount += 1;
      openMarketBuysUsd += safeVal;
    } else if (code === 'S') {
      openMarketSellsCount += 1;
      openMarketSellsUsd += safeVal;
    }

    if (tx.isRule10b51Plan === true) {
      rule10b51Count += 1;
    }

    const filingDate = String(tx.filingDate || '');
    if (filingDate > latestFilingDate) {
      latestFilingDate = filingDate;
    }

    const issuerKey = String(tx.issuerCik || tx.ticker || tx.issuerName || '').trim();
    if (issuerKey) {
      issuers.add(issuerKey);
    }
  }

  const buysUsdRounded = Number(openMarketBuysUsd.toFixed(2));
  const sellsUsdRounded = Number(openMarketSellsUsd.toFixed(2));
  const buySellRatio =
    sellsUsdRounded > 0 ? Number((buysUsdRounded / sellsUsdRounded).toFixed(4)) : null;

  const clusterBuys = detectClusterBuys(list, 2);

  return {
    totalTransactions: list.length,
    openMarketBuysCount,
    openMarketBuysUsd: buysUsdRounded,
    openMarketSellsCount,
    openMarketSellsUsd: sellsUsdRounded,
    buySellRatio,
    clusterBuysCount: clusterBuys.length,
    clusterBuys,
    latestFilingDate: latestFilingDate || 'N/A',
    uniqueIssuersCount: issuers.size,
    rule10b51Count,
  };
}

/**
 * Extract top open-market ('P') purchases made by C-Suite executives / officers
 * (or fallback to highest-conviction director purchases if fewer officer buys exist).
 * @param {Array<Record<string, any>>} transactions
 * @param {number} [limit]
 */
export function getCSuitePurchases(transactions, limit = 8) {
  const list = Array.isArray(transactions) ? transactions : [];
  const buys = list.filter((tx) => String(tx?.transactionCode || '').toUpperCase() === 'P');
  const officerBuys = buys.filter((tx) => isCSuiteOrOfficer(tx));
  const pool = officerBuys.length > 0 ? officerBuys : buys;

  return [...pool]
    .sort((a, b) => {
      const diff = Number(b.totalValueUsd || 0) - Number(a.totalValueUsd || 0);
      if (diff !== 0) return diff;
      return String(b.transactionDate || '').localeCompare(String(a.transactionDate || ''));
    })
    .slice(0, limit);
}

function escapeCsvCell(value) {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serialize filtered Form 4 transactions into an RFC-4180 CSV string.
 * @param {Array<Record<string, any>>} transactions
 */
export function transactionsToCsv(transactions) {
  const headers = [
    'Filing Date',
    'Transaction Date',
    'Ticker',
    'Issuer Name',
    'Insider Name',
    'Role Summary',
    'Transaction Code',
    'Transaction Label',
    'Shares',
    'Price Per Share (USD)',
    'Total Value (USD)',
    'Shares Owned After',
    'Ownership Nature',
    'Rule 10b5-1 Plan',
    'Accession Number',
    'SEC XML URL',
    'SEC Filing Index URL',
  ];

  const rows = [headers.map(escapeCsvCell).join(',')];
  const list = Array.isArray(transactions) ? transactions : [];

  for (const tx of list) {
    const cells = [
      tx.filingDate || '',
      tx.transactionDate || '',
      tx.ticker || '',
      tx.issuerName || '',
      tx.insiderName || '',
      tx.roleSummary || '',
      tx.transactionCode || '',
      tx.transactionLabel || getTransactionCodeMeta(tx.transactionCode).label,
      tx.shares ?? '',
      tx.pricePerShare ?? '',
      tx.totalValueUsd ?? '',
      tx.sharesOwnedAfter ?? '',
      tx.ownershipNature || '',
      tx.isRule10b51Plan ? 'Yes' : 'No',
      tx.accessionNumber || '',
      tx.filingXmlUrl || '',
      tx.secFilingIndexUrl || '',
    ];
    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return rows.join('\n');
}

/**
 * Format compact/standard USD string for UI display.
 * @param {number | null | undefined} value
 * @param {{ compact?: boolean }} [options]
 */
export function formatUsd(value, options = {}) {
  if (value == null || !Number.isFinite(Number(value))) {
    return '—';
  }
  const num = Number(value);
  if (options.compact) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      notation: 'compact',
      maximumFractionDigits: 2,
    }).format(num);
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: num >= 100 ? 0 : 2,
  }).format(num);
}

/**
 * Format share counts with thousand separators.
 * @param {number | null | undefined} value
 */
export function formatShares(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    return '—';
  }
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  }).format(Number(value));
}
