"""Unit and dataset validation tests for SEC EDGAR Form 4 ingestion pipeline."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = PROJECT_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from fetch_form4 import RateLimiter, build_analytics, parse_form4_xml  # noqa: E402

REAL_FORM4_SALE_XML = """<?xml version="1.0"?>
<ownershipDocument>
    <schemaVersion>X0609</schemaVersion>
    <documentType>4</documentType>
    <periodOfReport>2026-12-16</periodOfReport>
    <notSubjectToSection16>0</notSubjectToSection16>
    <issuer>
        <issuerCik>0001253689</issuerCik>
        <issuerName>CRESCENT BIOPHARMA, INC.</issuerName>
        <issuerTradingSymbol>CBIO</issuerTradingSymbol>
    </issuer>
    <reportingOwner>
        <reportingOwnerId>
            <rptOwnerCik>0001789545</rptOwnerCik>
            <rptOwnerName>Scalzo Richard William</rptOwnerName>
        </reportingOwnerId>
        <reportingOwnerRelationship>
            <isDirector>0</isDirector>
            <isOfficer>1</isOfficer>
            <isTenPercentOwner>0</isTenPercentOwner>
            <isOther>0</isOther>
            <officerTitle>Chief Financial Officer</officerTitle>
        </reportingOwnerRelationship>
    </reportingOwner>
    <aff10b5One>1</aff10b5One>
    <nonDerivativeTable>
        <nonDerivativeTransaction>
            <securityTitle><value>Ordinary Shares</value></securityTitle>
            <transactionDate><value>2026-12-16</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>S</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>568</value></transactionShares>
                <transactionPricePerShare><value>22.41</value></transactionPricePerShare>
                <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>20364</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
            <ownershipNature>
                <directOrIndirectOwnership><value>D</value></directOrIndirectOwnership>
            </ownershipNature>
        </nonDerivativeTransaction>
    </nonDerivativeTable>
</ownershipDocument>
"""

REAL_FORM4_BUY_XML = """<?xml version="1.0"?>
<ownershipDocument>
    <schemaVersion>X0609</schemaVersion>
    <documentType>4</documentType>
    <periodOfReport>2026-12-16</periodOfReport>
    <issuer>
        <issuerCik>0001970622</issuerCik>
        <issuerName>USA Rare Earth, Inc.</issuerName>
        <issuerTradingSymbol>USAR</issuerTradingSymbol>
    </issuer>
    <reportingOwner>
        <reportingOwnerId>
            <rptOwnerCik>0001458423</rptOwnerCik>
            <rptOwnerName>BLITZER MICHAEL</rptOwnerName>
        </reportingOwnerId>
        <reportingOwnerRelationship>
            <isDirector>true</isDirector>
            <isOfficer>false</isOfficer>
            <isTenPercentOwner>false</isTenPercentOwner>
            <isOther>false</isOther>
        </reportingOwnerRelationship>
    </reportingOwner>
    <aff10b5One>0</aff10b5One>
    <nonDerivativeTable>
        <nonDerivativeTransaction>
            <securityTitle><value>Common Stock</value></securityTitle>
            <transactionDate><value>2026-12-16</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>P</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>600000</value></transactionShares>
                <transactionPricePerShare><value>4.66</value></transactionPricePerShare>
                <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>2455537</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
            <ownershipNature>
                <directOrIndirectOwnership><value>D</value></directOrIndirectOwnership>
            </ownershipNature>
        </nonDerivativeTransaction>
        <nonDerivativeTransaction>
            <securityTitle><value>Common Stock</value></securityTitle>
            <transactionDate><value>2026-12-16</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>G</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>1000</value></transactionShares>
                <transactionPricePerShare><footnoteId id="F1"/></transactionPricePerShare>
                <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>2454537</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
            <ownershipNature>
                <directOrIndirectOwnership><value>I</value></directOrIndirectOwnership>
                <natureOfOwnership><value>By Family Trust</value></natureOfOwnership>
            </ownershipNature>
        </nonDerivativeTransaction>
    </nonDerivativeTable>
</ownershipDocument>
"""


def test_parse_form4_xml_sale_with_10b51() -> None:
    rows = parse_form4_xml(
        xml_content=REAL_FORM4_SALE_XML,
        accession_number="0001628280-26-079938",
        filing_date="2026-12-17",
        filing_xml_url="https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/wk-form4_1797510332.xml",
        sec_filing_index_url="https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/0001628280-26-079938-index.htm",
    )
    assert len(rows) == 1
    tx = rows[0]
    assert tx["ticker"] == "CBIO"
    assert tx["issuerCik"] == "0001253689"
    assert tx["issuerName"] == "CRESCENT BIOPHARMA, INC."
    assert tx["insiderName"] == "Scalzo Richard William"
    assert tx["isOfficer"] is True
    assert tx["isDirector"] is False
    assert tx["officerTitle"] == "Chief Financial Officer"
    assert tx["transactionCode"] == "S"
    assert tx["shares"] == 568.0
    assert tx["pricePerShare"] == 22.41
    assert tx["totalValueUsd"] == pytest.approx(12728.88, rel=1e-4)
    assert tx["sharesOwnedAfter"] == 20364.0
    assert tx["isRule10b51Plan"] is True


def test_parse_form4_xml_purchase_and_missing_price_gift() -> None:
    rows = parse_form4_xml(
        xml_content=REAL_FORM4_BUY_XML,
        accession_number="0001458423-26-000014",
        filing_date="2026-12-17",
        filing_xml_url="https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/wk-form4_1797505660.xml",
        sec_filing_index_url="https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/0001458423-26-000014-index.htm",
    )
    assert len(rows) == 2
    buy_tx, gift_tx = rows
    assert buy_tx["isDirector"] is True
    assert buy_tx["isOfficer"] is False
    assert buy_tx["transactionCode"] == "P"
    assert buy_tx["totalValueUsd"] == 2796000.0
    assert buy_tx["isRule10b51Plan"] is False

    assert gift_tx["transactionCode"] == "G"
    assert gift_tx["pricePerShare"] is None
    assert gift_tx["totalValueUsd"] == 0.0
    assert gift_tx["ownershipNature"] == "I"
    assert gift_tx["indirectNature"] == "By Family Trust"


def test_build_analytics_detects_cluster_buys() -> None:
    buy_1 = parse_form4_xml(
        REAL_FORM4_BUY_XML,
        "0001458423-26-000014",
        "2026-12-17",
        "https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/wk-form4.xml",
        "https://www.sec.gov/Archives/edgar/data/1970622/000145842326000014/0001458423-26-000014-index.htm",
    )[0]
    buy_2_xml = REAL_FORM4_BUY_XML.replace("0001458423", "0001988881").replace(
        "BLITZER MICHAEL", "BALLARD JOSHUA"
    )
    buy_2 = parse_form4_xml(
        buy_2_xml,
        "0001988881-26-000015",
        "2026-12-17",
        "https://www.sec.gov/Archives/edgar/data/1970622/000198888126000015/wk-form4.xml",
        "https://www.sec.gov/Archives/edgar/data/1970622/000198888126000015/0001988881-26-000015-index.htm",
    )[0]
    sale_1 = parse_form4_xml(
        REAL_FORM4_SALE_XML,
        "0001628280-26-079938",
        "2026-12-17",
        "https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/wk-form4.xml",
        "https://www.sec.gov/Archives/edgar/data/1253689/000162828026079938/0001628280-26-079938-index.htm",
    )[0]

    analytics = build_analytics([buy_1, buy_2, sale_1], total_filings_parsed=3)
    assert analytics["totalFilingsParsed"] == 3
    assert analytics["totalTransactions"] == 3
    assert analytics["openMarketBuysCount"] == 2
    assert analytics["openMarketSellsCount"] == 1
    assert len(analytics["clusterBuyTickers"]) == 1
    assert analytics["clusterBuyTickers"][0]["ticker"] == "USAR"
    assert analytics["clusterBuyTickers"][0]["distinctInsidersCount"] == 2
    assert analytics["topBuys"][0]["totalValueUsd"] == 2796000.0


def test_rate_limiter_enforces_sec_interval() -> None:
    limiter = RateLimiter(min_interval_sec=0.26)
    import time

    t0 = time.monotonic()
    limiter.wait()
    limiter.wait()
    elapsed = time.monotonic() - t0
    assert elapsed >= 0.24


def test_live_insider_trades_dataset_schema_and_consistency() -> None:
    data_path = PROJECT_ROOT / "data" / "insider_trades.json"
    assert data_path.is_file(), "data/insider_trades.json must exist"
    payload = json.loads(data_path.read_text(encoding="utf-8"))

    required_keys = {
        "updatedAtUtc",
        "totalFilingsParsed",
        "totalTransactions",
        "openMarketBuysCount",
        "openMarketBuysUsd",
        "openMarketSellsCount",
        "openMarketSellsUsd",
        "clusterBuyTickers",
        "topBuys",
        "transactions",
    }
    assert required_keys.issubset(payload.keys())
    assert payload["totalFilingsParsed"] >= 10
    assert payload["totalTransactions"] == len(payload["transactions"])
    assert len(payload["transactions"]) >= 10

    buys = [t for t in payload["transactions"] if t["transactionCode"] == "P"]
    sells = [t for t in payload["transactions"] if t["transactionCode"] == "S"]
    assert payload["openMarketBuysCount"] == len(buys)
    assert payload["openMarketSellsCount"] == len(sells)
    assert payload["openMarketBuysUsd"] == pytest.approx(
        sum(float(t["totalValueUsd"]) for t in buys), abs=0.05
    )
    assert payload["openMarketSellsUsd"] == pytest.approx(
        sum(float(t["totalValueUsd"]) for t in sells), abs=0.05
    )

    for tx in payload["transactions"][:15]:
        assert tx["accessionNumber"]
        assert tx["filingXmlUrl"].startswith("https://www.sec.gov/Archives/edgar/data/")
        assert tx["secFilingIndexUrl"].startswith("https://www.sec.gov/Archives/edgar/data/")
        assert tx["transactionCode"]
