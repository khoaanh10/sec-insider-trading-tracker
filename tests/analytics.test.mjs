import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDashboardMetrics,
  detectClusterBuys,
  filterTransactions,
  getCSuitePurchases,
  sortTransactions,
  transactionsToCsv,
} from '../src/analytics.mjs';

const SAMPLE_TRANSACTIONS = [
  {
    id: '0001-1',
    accessionNumber: '0001458423-26-000014',
    filingDate: '2026-12-17',
    transactionDate: '2026-12-16',
    issuerCik: '0001970622',
    issuerName: 'USA Rare Earth, Inc.',
    ticker: 'USAR',
    insiderName: 'BLITZER MICHAEL',
    insiderCik: '0001458423',
    isDirector: true,
    isOfficer: false,
    officerTitle: '',
    isTenPercentOwner: false,
    roleSummary: 'Director',
    transactionCode: 'P',
    transactionLabel: 'Open-Market Purchase',
    shares: 600000,
    pricePerShare: 4.66,
    totalValueUsd: 2796000,
    sharesOwnedAfter: 2455537,
    ownershipNature: 'D',
    isRule10b51Plan: false,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/wk-form4.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/0001458423-26-000014-index.htm',
  },
  {
    id: '0002-1',
    accessionNumber: '0001458423-26-000015',
    filingDate: '2026-12-17',
    transactionDate: '2026-12-16',
    issuerCik: '0001970622',
    issuerName: 'USA Rare Earth, Inc.',
    ticker: 'USAR',
    insiderName: 'BALLARD JOSHUA',
    insiderCik: '0001988881',
    isDirector: true,
    isOfficer: true,
    officerTitle: 'Chief Executive Officer',
    isTenPercentOwner: false,
    roleSummary: 'Chief Executive Officer · Director',
    transactionCode: 'P',
    transactionLabel: 'Open-Market Purchase',
    shares: 45000,
    pricePerShare: 4.72,
    totalValueUsd: 212400,
    sharesOwnedAfter: 345000,
    ownershipNature: 'D',
    isRule10b51Plan: false,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1970622/000145842326000015/wk-form4.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1970622/000145842326000015/0001458423-26-000015-index.htm',
  },
  {
    id: '0003-1',
    accessionNumber: '0001193125-26-500273',
    filingDate: '2026-12-17',
    transactionDate: '2026-12-15',
    issuerCik: '0001819580',
    issuerName: 'Yatsen Holding Ltd',
    ticker: 'YSG',
    insiderName: 'Yang Donghao',
    insiderCik: '0001501343',
    isDirector: true,
    isOfficer: true,
    officerTitle: 'Chief Financial Officer',
    isTenPercentOwner: false,
    roleSummary: 'Chief Financial Officer · Director',
    transactionCode: 'P',
    transactionLabel: 'Open-Market Purchase',
    shares: 706640,
    pricePerShare: 0.127,
    totalValueUsd: 89743.28,
    sharesOwnedAfter: 91006840,
    ownershipNature: 'D',
    isRule10b51Plan: false,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1819580/000119312526500273/ownership.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1819580/000119312526500273/0001193125-26-500273-index.htm',
  },
  {
    id: '0003-2',
    accessionNumber: '0001193125-26-500273',
    filingDate: '2026-12-17',
    transactionDate: '2026-12-16',
    issuerCik: '0001819580',
    issuerName: 'Yatsen Holding Ltd',
    ticker: 'YSG',
    insiderName: 'Yang Donghao',
    insiderCik: '0001501343',
    isDirector: true,
    isOfficer: true,
    officerTitle: 'Chief Financial Officer',
    isTenPercentOwner: false,
    roleSummary: 'Chief Financial Officer · Director',
    transactionCode: 'P',
    transactionLabel: 'Open-Market Purchase',
    shares: 706640,
    pricePerShare: 0.1254,
    totalValueUsd: 88612.66,
    sharesOwnedAfter: 90300200,
    ownershipNature: 'D',
    isRule10b51Plan: false,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1819580/000119312526500273/ownership.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1819580/000119312526500273/0001193125-26-500273-index.htm',
  },
  {
    id: '0004-1',
    accessionNumber: '0001628280-26-079938',
    filingDate: '2026-12-17',
    transactionDate: '2026-12-16',
    issuerCik: '0001253689',
    issuerName: 'CRESCENT BIOPHARMA, INC.',
    ticker: 'CBIO',
    insiderName: 'Scalzo Richard William',
    insiderCik: '0001789545',
    isDirector: false,
    isOfficer: true,
    officerTitle: 'Chief Financial Officer',
    isTenPercentOwner: false,
    roleSummary: 'Chief Financial Officer',
    transactionCode: 'S',
    transactionLabel: 'Open-Market Sale',
    shares: 568,
    pricePerShare: 22.41,
    totalValueUsd: 12728.88,
    sharesOwnedAfter: 20364,
    ownershipNature: 'D',
    isRule10b51Plan: true,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/wk-form4.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/0001628280-26-079938-index.htm',
  },
  {
    id: '0005-1',
    accessionNumber: '0001213900-26-130500',
    filingDate: '2026-12-16',
    transactionDate: '2026-12-15',
    issuerCik: '0001529113',
    issuerName: 'XTI Aerospace, Inc.',
    ticker: 'XTIA',
    insiderName: 'Pacific Horizon Holdings LP',
    insiderCik: '0001999111',
    isDirector: false,
    isOfficer: false,
    officerTitle: '',
    isTenPercentOwner: true,
    roleSummary: '10% Owner',
    transactionCode: 'S',
    transactionLabel: 'Open-Market Sale',
    shares: 500000,
    pricePerShare: 0.65,
    totalValueUsd: 325000,
    sharesOwnedAfter: 4500000,
    ownershipNature: 'I',
    isRule10b51Plan: false,
    filingXmlUrl: 'https://www.sec.gov/Archives/edgar/data/1529113/000121390026130500/ownership.xml',
    secFilingIndexUrl: 'https://www.sec.gov/Archives/edgar/data/1529113/000121390026130500/0001213900-26-130500-index.htm',
  },
];

test('filterTransactions handles search, code, role, minUsd, and exclude10b51', () => {
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { transactionCode: 'P' }).length, 4);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { transactionCode: 'S' }).length, 2);
  assert.equal(
    filterTransactions(SAMPLE_TRANSACTIONS, { transactionCode: 'S', exclude10b51: true }).length,
    1,
  );
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { role: 'OFFICER' }).length, 4);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { role: 'DIRECTOR' }).length, 4);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { role: 'TEN_PERCENT' }).length, 1);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { minUsd: 100000 }).length, 3);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { search: 'crescent' }).length, 1);
  assert.equal(filterTransactions(SAMPLE_TRANSACTIONS, { search: 'blitzer' }).length, 1);
});

test('sortTransactions sorts numeric and string fields in asc and desc order', () => {
  const byValueAsc = sortTransactions(SAMPLE_TRANSACTIONS, 'totalValueUsd', 'asc');
  assert.equal(byValueAsc[0].id, '0004-1');
  assert.equal(byValueAsc.at(-1).id, '0001-1');

  const byTickerAsc = sortTransactions(SAMPLE_TRANSACTIONS, 'ticker', 'asc');
  assert.equal(byTickerAsc[0].ticker, 'CBIO');
  assert.equal(byTickerAsc.at(-1).ticker, 'YSG');
});

test('detectClusterBuys requires distinct insiders buying P and ignores repeat buys by same insider', () => {
  const clusters = detectClusterBuys(SAMPLE_TRANSACTIONS, 2);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].ticker, 'USAR');
  assert.equal(clusters[0].distinctInsidersCount, 2);
  assert.equal(clusters[0].transactionCount, 2);
  assert.equal(clusters[0].totalValueUsd, 3008400);
});

test('computeDashboardMetrics aggregates totals, ratio, and 10b5-1 counts accurately', () => {
  const metrics = computeDashboardMetrics(SAMPLE_TRANSACTIONS);
  assert.equal(metrics.totalTransactions, 6);
  assert.equal(metrics.openMarketBuysCount, 4);
  assert.equal(metrics.openMarketBuysUsd, 3186755.94);
  assert.equal(metrics.openMarketSellsCount, 2);
  assert.equal(metrics.openMarketSellsUsd, 337728.88);
  assert.equal(metrics.clusterBuysCount, 1);
  assert.equal(metrics.rule10b51Count, 1);
  assert.equal(metrics.latestFilingDate, '2026-12-17');
  assert.ok(metrics.buySellRatio > 9);
});

test('getCSuitePurchases filters officer purchases and sorts by USD size', () => {
  const csuite = getCSuitePurchases(SAMPLE_TRANSACTIONS, 5);
  assert.equal(csuite.length, 3);
  assert.equal(csuite[0].insiderName, 'BALLARD JOSHUA');
  assert.equal(csuite[0].totalValueUsd, 212400);
});

test('transactionsToCsv outputs valid RFC-4180 CSV with escaped issuer commas', () => {
  const csv = transactionsToCsv([SAMPLE_TRANSACTIONS[0], SAMPLE_TRANSACTIONS[4]]);
  const lines = csv.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Filing Date,Transaction Date,Ticker,/);
  assert.match(lines[1], /"USA Rare Earth, Inc\."/);
  assert.match(lines[2], /"CRESCENT BIOPHARMA, INC\."/);
  assert.match(lines[2], /,Yes,/);
});
