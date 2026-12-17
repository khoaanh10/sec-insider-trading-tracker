import {
  computeDashboardMetrics,
  detectClusterBuys,
  filterTransactions,
  formatShares,
  formatUsd,
  getCSuitePurchases,
  getTransactionCodeMeta,
  sortTransactions,
  transactionsToCsv,
} from './src/analytics.mjs';

const state = {
  dataset: null,
  transactions: [],
  filtered: [],
  filters: {
    search: '',
    transactionCode: 'ALL',
    role: 'ALL',
    minUsd: 0,
    exclude10b51: false,
  },
  sortBy: 'filingDate',
  sortDir: 'desc',
};

const els = {
  statusText: document.getElementById('live-status-text'),
  heroMetaCaption: document.getElementById('hero-meta-caption'),
  kpiBuysUsd: document.getElementById('kpi-buys-usd'),
  kpiBuysMeta: document.getElementById('kpi-buys-meta'),
  kpiSellsUsd: document.getElementById('kpi-sells-usd'),
  kpiSellsMeta: document.getElementById('kpi-sells-meta'),
  kpiRatio: document.getElementById('kpi-ratio'),
  kpiRatioMeta: document.getElementById('kpi-ratio-meta'),
  kpiClusters: document.getElementById('kpi-clusters'),
  kpiClustersMeta: document.getElementById('kpi-clusters-meta'),
  kpiLatestDate: document.getElementById('kpi-latest-date'),
  kpiLatestMeta: document.getElementById('kpi-latest-meta'),
  clusterList: document.getElementById('cluster-spotlight-list'),
  clusterBadge: document.getElementById('cluster-count-badge'),
  csuiteList: document.getElementById('csuite-feed-list'),
  searchInput: document.getElementById('filter-search'),
  codeSelect: document.getElementById('filter-code'),
  roleSelect: document.getElementById('filter-role'),
  minUsdSelect: document.getElementById('filter-min-usd'),
  exclude10b51Input: document.getElementById('filter-exclude-10b51'),
  resetBtn: document.getElementById('reset-filters-btn'),
  exportCsvBtn: document.getElementById('export-csv-btn'),
  toolbarSummary: document.getElementById('toolbar-summary'),
  tableBody: document.getElementById('transactions-tbody'),
  quickCodeButtons: Array.from(document.querySelectorAll('[data-quick-code]')),
  sortButtons: Array.from(document.querySelectorAll('[data-sort]')),
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatUtcTimestamp(isoStr) {
  if (!isoStr) return 'Recently synced';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function applyTickerQuickFilter(ticker, code = 'P') {
  state.filters.search = ticker === 'N/A' ? '' : ticker;
  state.filters.transactionCode = code;
  if (els.searchInput) els.searchInput.value = state.filters.search;
  if (els.codeSelect) els.codeSelect.value = state.filters.transactionCode;
  syncQuickCodeButtons();
  refreshTable();
  document.getElementById('live-tape')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderTopKpis(dataset, metrics) {
  const filingsCount = dataset?.totalFilingsParsed ?? 0;
  const totalTx = metrics.totalTransactions;

  els.statusText.textContent = `LIVE SEC EDGAR FEED · UPDATED ${formatUtcTimestamp(dataset?.updatedAtUtc)} · ${filingsCount} FORM 4 FILINGS`;
  if (els.heroMetaCaption) {
    els.heroMetaCaption.textContent = `${filingsCount} Form 4 XMLs · ${totalTx} Transactions`;
  }

  els.kpiBuysUsd.textContent = formatUsd(metrics.openMarketBuysUsd, { compact: true });
  els.kpiBuysMeta.textContent = `${metrics.openMarketBuysCount} open-market purchases (Code P)`;

  els.kpiSellsUsd.textContent = formatUsd(metrics.openMarketSellsUsd, { compact: true });
  els.kpiSellsMeta.textContent = `${metrics.openMarketSellsCount} open-market sales (Code S)`;

  if (metrics.buySellRatio !== null) {
    els.kpiRatio.textContent = `${metrics.buySellRatio.toFixed(2)}x`;
    els.kpiRatioMeta.textContent =
      metrics.buySellRatio >= 1
        ? 'Buy USD exceeds Sell USD in live window'
        : 'Routine sales exceed buys by dollar volume';
  } else {
    els.kpiRatio.textContent = metrics.openMarketBuysCount > 0 ? 'Buy-Only' : '0.00x';
    els.kpiRatioMeta.textContent = 'No open-market sales in current batch';
  }

  const clusterCount = metrics.clusterBuys.length;
  els.kpiClusters.textContent = String(clusterCount);
  els.kpiClustersMeta.textContent =
    clusterCount > 0
      ? `${clusterCount} issuer(s) with >= 2 distinct Code P buyers`
      : 'Threshold: >= 2 distinct Code P insiders per issuer';

  els.kpiLatestDate.textContent = metrics.latestFilingDate;
  els.kpiLatestMeta.textContent = `${filingsCount} XML filings · ${metrics.uniqueIssuersCount} issuers`;
}

function renderClusterSpotlights(dataset, transactions) {
  const clusters =
    Array.isArray(dataset?.clusterBuyTickers) && dataset.clusterBuyTickers.length > 0
      ? dataset.clusterBuyTickers
      : detectClusterBuys(transactions, 2);

  els.clusterBadge.textContent = `${clusters.length} CLUSTER${clusters.length === 1 ? '' : 'S'}`;
  els.clusterList.replaceChildren();

  if (clusters.length > 0) {
    for (const cluster of clusters.slice(0, 6)) {
      const card = el('div', 'spotlight-item');
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.addEventListener('click', () => applyTickerQuickFilter(cluster.ticker, 'P'));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          applyTickerQuickFilter(cluster.ticker, 'P');
        }
      });

      const left = el('div', 'spotlight-left');
      const top = el('div', 'spotlight-top');
      top.append(
        el('span', 'ticker-badge', cluster.ticker),
        el('span', 'spotlight-issuer', cluster.issuerName || cluster.issuerCik),
      );
      const insiderSummary = (cluster.insiders || [])
        .map((ins) => `${ins.insiderName} (${ins.roleSummary})`)
        .slice(0, 3)
        .join(' · ');
      const detail = el(
        'div',
        'spotlight-detail',
        `${cluster.distinctInsidersCount} distinct buyers · ${insiderSummary}`,
      );
      left.append(top, detail);

      const right = el('div', 'spotlight-right');
      right.append(
        el('div', 'spotlight-usd', formatUsd(cluster.totalValueUsd, { compact: true })),
        el('div', 'spotlight-meta', `${formatShares(cluster.totalShares)} shs · ${cluster.latestDate}`),
      );

      card.append(left, right);
      els.clusterList.append(card);
    }
    return;
  }

  const radarBox = el('div', 'empty-radar');
  radarBox.append(
    el(
      'p',
      '',
      'No multi-insider (>= 2 distinct Code P buyers) cluster signals triggered inside this 40-filing SEC batch. Jump straight to the highest-conviction single-insider discretionary buys:',
    ),
  );

  const pills = el('div', 'conviction-pills');
  const topBuys = (dataset?.topBuys || transactions.filter((t) => t.transactionCode === 'P')).slice(
    0,
    5,
  );

  if (topBuys.length === 0) {
    pills.append(el('span', 'spotlight-meta', 'No Code P purchases in current window.'));
  } else {
    for (const buy of topBuys) {
      const btn = el(
        'button',
        'conviction-pill',
        `${buy.ticker} · ${formatUsd(buy.totalValueUsd, { compact: true })} (${buy.roleSummary})`,
      );
      btn.type = 'button';
      btn.addEventListener('click', () => applyTickerQuickFilter(buy.ticker, 'P'));
      pills.append(btn);
    }
  }
  radarBox.append(pills);
  els.clusterList.append(radarBox);
}

function renderCSuiteFeed(transactions) {
  const purchases = getCSuitePurchases(transactions, 5);
  els.csuiteList.replaceChildren();

  if (purchases.length === 0) {
    const empty = el('div', 'empty-radar');
    empty.append(el('p', '', 'No open-market (Code P) executive purchases in the current filing window.'));
    els.csuiteList.append(empty);
    return;
  }

  for (const tx of purchases) {
    const item = el('div', 'spotlight-item');
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', '0');
    item.addEventListener('click', () => applyTickerQuickFilter(tx.ticker, 'P'));
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        applyTickerQuickFilter(tx.ticker, 'P');
      }
    });

    const left = el('div', 'spotlight-left');
    const top = el('div', 'spotlight-top');
    top.append(
      el('span', 'ticker-badge', tx.ticker || 'N/A'),
      el('span', 'spotlight-issuer', tx.insiderName),
    );
    left.append(
      top,
      el(
        'div',
        'spotlight-detail',
        `${tx.roleSummary} @ ${tx.issuerName} · ${tx.transactionDate}`,
      ),
    );

    const right = el('div', 'spotlight-right');
    right.append(
      el('div', 'spotlight-usd', formatUsd(tx.totalValueUsd)),
      el(
        'div',
        'spotlight-meta',
        `${formatShares(tx.shares)} shs @ ${tx.pricePerShare != null ? formatUsd(tx.pricePerShare) : 'N/A'}`,
      ),
    );

    item.append(left, right);
    els.csuiteList.append(item);
  }
}

function syncQuickCodeButtons() {
  for (const btn of els.quickCodeButtons) {
    const code = btn.getAttribute('data-quick-code');
    btn.classList.toggle('active', code === state.filters.transactionCode);
  }
}

function syncSortIndicators() {
  for (const btn of els.sortButtons) {
    const field = btn.getAttribute('data-sort');
    const arrowSpan = btn.querySelector('.sort-arrow');
    const active = field === state.sortBy;
    btn.classList.toggle('active', active);
    if (arrowSpan) {
      arrowSpan.textContent = active ? (state.sortDir === 'asc' ? '▲' : '▼') : '↕';
    }
  }
}

function renderTable(rows) {
  els.tableBody.replaceChildren();

  if (rows.length === 0) {
    const tr = el('tr');
    const td = el('td');
    td.colSpan = 10;
    td.style.textAlign = 'center';
    td.style.padding = '32px 16px';
    td.style.color = 'var(--text-secondary)';
    td.append(
      document.createTextNode('No SEC Form 4 transactions match the active filters. '),
    );
    const resetLink = el('button', 'btn', 'Reset filters');
    resetLink.type = 'button';
    resetLink.style.marginLeft = '8px';
    resetLink.addEventListener('click', resetAllFilters);
    td.append(resetLink);
    tr.append(td);
    els.tableBody.append(tr);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const tx of rows) {
    const tr = el('tr');

    // Filing / Tx Date
    const tdDate = el('td', 'mono');
    tdDate.append(
      document.createTextNode(tx.filingDate || '—'),
      el('span', 'subline', `Tx: ${tx.transactionDate || '—'}`),
    );

    // Ticker & Issuer
    const tdIssuer = el('td');
    const tickerBtn = el('button', 'ticker-badge', tx.ticker || 'N/A');
    tickerBtn.type = 'button';
    tickerBtn.style.cursor = 'pointer';
    tickerBtn.title = `Filter tape by ${tx.ticker}`;
    tickerBtn.addEventListener('click', () => applyTickerQuickFilter(tx.ticker, 'ALL'));
    const issuerSpan = el('span', 'issuer-name', tx.issuerName || tx.issuerCik);
    issuerSpan.title = tx.issuerName || '';
    tdIssuer.append(tickerBtn, issuerSpan);

    // Insider & Role
    const tdInsider = el('td');
    const insiderStrong = el('strong', '', tx.insiderName);
    insiderStrong.style.fontSize = '0.83rem';
    const ownershipText =
      tx.ownershipNature === 'I'
        ? `Indirect${tx.indirectNature ? ` (${tx.indirectNature})` : ''}`
        : 'Direct';
    tdInsider.append(
      insiderStrong,
      el('span', 'subline', `${tx.roleSummary} · ${ownershipText}`),
    );

    // Code
    const tdCode = el('td');
    const meta = getTransactionCodeMeta(tx.transactionCode);
    const pill = el('span', `code-pill ${meta.tone}`, `${tx.transactionCode} · ${meta.badge}`);
    pill.title = meta.label;
    tdCode.append(pill);

    // Shares
    const tdShares = el('td', 'num mono', formatShares(tx.shares));

    // Price
    const tdPrice = el(
      'td',
      'num mono',
      tx.pricePerShare != null ? formatUsd(tx.pricePerShare) : '—',
    );

    // Total Value
    const tdVal = el(
      'td',
      'num mono',
      tx.totalValueUsd > 0 ? formatUsd(tx.totalValueUsd) : '—',
    );
    if (tx.transactionCode === 'P' && tx.totalValueUsd > 0) {
      tdVal.style.color = 'var(--accent-emerald)';
      tdVal.style.fontWeight = '700';
    } else if (tx.transactionCode === 'S' && tx.totalValueUsd > 0) {
      tdVal.style.color = 'var(--accent-rose)';
    }

    // Shares Owned After
    const tdAfter = el('td', 'num mono', formatShares(tx.sharesOwnedAfter));

    // 10b5-1
    const tdPlan = el('td');
    tdPlan.append(
      tx.isRule10b51Plan
        ? el('span', 'plan-badge yes', '10b5-1')
        : el('span', 'plan-badge no', 'Discretionary'),
    );

    // SEC Links
    const tdLinks = el('td');
    const linksWrap = el('div', 'sec-links');
    if (tx.filingXmlUrl) {
      const xmlA = el('a', 'sec-link-btn', 'XML');
      xmlA.href = tx.filingXmlUrl;
      xmlA.target = '_blank';
      xmlA.rel = 'noopener noreferrer';
      linksWrap.append(xmlA);
    }
    if (tx.secFilingIndexUrl) {
      const idxA = el('a', 'sec-link-btn', 'SEC');
      idxA.href = tx.secFilingIndexUrl;
      idxA.target = '_blank';
      idxA.rel = 'noopener noreferrer';
      linksWrap.append(idxA);
    }
    tdLinks.append(linksWrap);

    tr.append(
      tdDate,
      tdIssuer,
      tdInsider,
      tdCode,
      tdShares,
      tdPrice,
      tdVal,
      tdAfter,
      tdPlan,
      tdLinks,
    );
    fragment.append(tr);
  }

  els.tableBody.append(fragment);
}

function refreshTable() {
  const filtered = filterTransactions(state.transactions, state.filters);
  const sorted = sortTransactions(filtered, state.sortBy, state.sortDir);
  state.filtered = sorted;

  const filteredMetrics = computeDashboardMetrics(sorted);
  els.toolbarSummary.textContent =
    `Showing ${sorted.length} of ${state.transactions.length} transactions · ` +
    `Filtered Buys: ${formatUsd(filteredMetrics.openMarketBuysUsd, { compact: true })} · ` +
    `Filtered Sells: ${formatUsd(filteredMetrics.openMarketSellsUsd, { compact: true })}`;

  syncSortIndicators();
  renderTable(sorted);
}

function resetAllFilters() {
  state.filters = {
    search: '',
    transactionCode: 'ALL',
    role: 'ALL',
    minUsd: 0,
    exclude10b51: false,
  };
  els.searchInput.value = '';
  els.codeSelect.value = 'ALL';
  els.roleSelect.value = 'ALL';
  els.minUsdSelect.value = '0';
  els.exclude10b51Input.checked = false;
  syncQuickCodeButtons();
  refreshTable();
}

function handleExportCsv() {
  const csvContent = transactionsToCsv(state.filtered);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const today = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `sec-form4-insider-trades-${today}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function bindEvents() {
  els.searchInput?.addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    refreshTable();
  });

  els.codeSelect?.addEventListener('change', (e) => {
    state.filters.transactionCode = e.target.value;
    syncQuickCodeButtons();
    refreshTable();
  });

  els.roleSelect?.addEventListener('change', (e) => {
    state.filters.role = e.target.value;
    refreshTable();
  });

  els.minUsdSelect?.addEventListener('change', (e) => {
    state.filters.minUsd = Number(e.target.value || 0);
    refreshTable();
  });

  els.exclude10b51Input?.addEventListener('change', (e) => {
    state.filters.exclude10b51 = Boolean(e.target.checked);
    refreshTable();
  });

  for (const btn of els.quickCodeButtons) {
    btn.addEventListener('click', () => {
      state.filters.transactionCode = btn.getAttribute('data-quick-code') || 'ALL';
      if (els.codeSelect) els.codeSelect.value = state.filters.transactionCode;
      syncQuickCodeButtons();
      refreshTable();
    });
  }

  for (const btn of els.sortButtons) {
    btn.addEventListener('click', () => {
      const field = btn.getAttribute('data-sort');
      if (!field) return;
      if (state.sortBy === field) {
        state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sortBy = field;
        state.sortDir = field === 'ticker' || field === 'insiderName' ? 'asc' : 'desc';
      }
      refreshTable();
    });
  }

  els.resetBtn?.addEventListener('click', resetAllFilters);
  els.exportCsvBtn?.addEventListener('click', handleExportCsv);
}

async function init() {
  bindEvents();
  try {
    const resp = await fetch('./data/insider_trades.json', { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading insider_trades.json`);
    }
    const dataset = await resp.json();
    state.dataset = dataset;
    state.transactions = Array.isArray(dataset.transactions) ? dataset.transactions : [];

    const metrics = computeDashboardMetrics(state.transactions);
    renderTopKpis(dataset, metrics);
    renderClusterSpotlights(dataset, state.transactions);
    renderCSuiteFeed(state.transactions);
    syncQuickCodeButtons();
    refreshTable();
  } catch (err) {
    els.statusText.textContent = 'FEED LOAD ERROR · VERIFY DATA/INSIDER_TRADES.JSON';
    els.tableBody.replaceChildren();
    const tr = el('tr');
    const td = el('td', '', `Unable to load SEC Form 4 dataset: ${err.message}`);
    td.colSpan = 10;
    td.style.padding = '24px';
    td.style.color = 'var(--accent-rose)';
    tr.append(td);
    els.tableBody.append(tr);
  }
}

init();
