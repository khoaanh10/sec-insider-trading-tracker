"""Live SEC EDGAR Form 4 XML ingestion and analytics pipeline.

Fetches recent Form 4 filings from SEC EDGAR EFTS search-index, downloads the
canonical Form 4 XML documents under strict SEC fair-access rate limiting
(<= 4 requests/sec, 0.26s minimum interval), parses <ownershipDocument> rows
with lxml.etree, computes aggregate analytics and cluster-buy signals, and
writes data/insider_trades.json.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from lxml import etree

SEC_USER_AGENT = "OpenInsiderTracker/1.0 (ops@khoaanh-dev.org)"
EFTS_SEARCH_URL = "https://efts.sec.gov/LATEST/search-index"
SEC_ARCHIVES_BASE = "https://www.sec.gov/Archives/edgar/data"
MIN_REQUEST_INTERVAL_SEC = 0.26
DEFAULT_FETCH_LIMIT = 45

TRANSACTION_CODE_LABELS: dict[str, str] = {
    "P": "Open-Market Purchase",
    "S": "Open-Market Sale",
    "M": "Option Exercise",
    "A": "Grant / Award",
    "F": "Tax Withholding",
    "G": "Bona Fide Gift",
    "D": "Disposition to Issuer",
    "C": "Derivative Conversion",
    "J": "Other Acquisition / Disposition",
    "W": "Will / Laws of Descent",
    "K": "Equity Swap",
    "I": "Discretionary Transaction",
    "U": "Tender of Shares",
    "V": "Voluntary Report",
}

INVALID_TICKERS = {"", "NONE", "N/A", "NA", "NULL", "-"}


class RateLimiter:
    """Enforces a strict minimum interval between sequential HTTP requests."""

    def __init__(self, min_interval_sec: float = MIN_REQUEST_INTERVAL_SEC) -> None:
        self.min_interval_sec = float(min_interval_sec)
        self._last_request_ts: float | None = None

    def wait(self) -> None:
        """Sleep if needed so consecutive requests obey SEC fair-access limits."""
        now = time.monotonic()
        if self._last_request_ts is not None:
            elapsed = now - self._last_request_ts
            remaining = self.min_interval_sec - elapsed
            if remaining > 0:
                time.sleep(remaining)
        self._last_request_ts = time.monotonic()


def _node_text(parent: etree._Element | None, xpath: str) -> str:
    if parent is None:
        return ""
    found = parent.find(xpath)
    if found is None or found.text is None:
        return ""
    return " ".join(found.text.split()).strip()


def _parse_bool(raw: str) -> bool:
    return raw.strip().lower() in {"1", "true", "yes", "y"}


def _parse_float(raw: str) -> float | None:
    cleaned = raw.replace(",", "").replace("$", "").strip()
    if not cleaned:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _normalize_cik(raw: str) -> str:
    digits = "".join(ch for ch in raw.strip() if ch.isdigit())
    return digits.zfill(10) if digits else ""


def _build_role_summary(
    is_director: bool,
    is_officer: bool,
    officer_title: str,
    is_ten_percent_owner: bool,
    is_other: bool,
    other_text: str,
) -> str:
    parts: list[str] = []
    if is_officer:
        parts.append(officer_title if officer_title else "Officer")
    elif officer_title:
        parts.append(officer_title)
    if is_director:
        parts.append("Director")
    if is_ten_percent_owner:
        parts.append("10% Owner")
    if is_other and other_text:
        parts.append(other_text)
    elif is_other and not parts:
        parts.append("Other Insider")
    return " · ".join(parts) if parts else "Insider"


def parse_form4_xml(
    xml_content: bytes | str,
    accession_number: str,
    filing_date: str,
    filing_xml_url: str,
    sec_filing_index_url: str,
) -> list[dict[str, Any]]:
    """Parse an SEC Form 4 <ownershipDocument> XML payload into transaction dicts."""
    raw_bytes = xml_content.encode("utf-8") if isinstance(xml_content, str) else xml_content
    parser = etree.XMLParser(resolve_entities=False, no_network=True, recover=True)
    root = etree.fromstring(raw_bytes, parser=parser)
    if root is None or root.tag != "ownershipDocument":
        return []

    period_of_report = _node_text(root, "periodOfReport") or filing_date
    issuer_el = root.find("issuer")
    issuer_cik = _normalize_cik(_node_text(issuer_el, "issuerCik"))
    issuer_name = _node_text(issuer_el, "issuerName")
    ticker = _node_text(issuer_el, "issuerTradingSymbol").upper()
    if ticker in INVALID_TICKERS:
        ticker = ""

    owner_names: list[str] = []
    owner_ciks: list[str] = []
    is_director = False
    is_officer = False
    is_ten_percent_owner = False
    is_other = False
    officer_title = ""
    other_text = ""

    for owner_el in root.findall("reportingOwner"):
        name = _node_text(owner_el, "reportingOwnerId/rptOwnerName")
        if name and name not in owner_names:
            owner_names.append(name)
        ocik = _normalize_cik(_node_text(owner_el, "reportingOwnerId/rptOwnerCik"))
        if ocik and ocik not in owner_ciks:
            owner_ciks.append(ocik)

        rel_el = owner_el.find("reportingOwnerRelationship")
        if rel_el is not None:
            is_director = is_director or _parse_bool(_node_text(rel_el, "isDirector"))
            is_officer = is_officer or _parse_bool(_node_text(rel_el, "isOfficer"))
            is_ten_percent_owner = is_ten_percent_owner or _parse_bool(
                _node_text(rel_el, "isTenPercentOwner")
            )
            is_other = is_other or _parse_bool(_node_text(rel_el, "isOther"))
            if not officer_title:
                officer_title = _node_text(rel_el, "officerTitle")
            if not other_text:
                other_text = _node_text(rel_el, "otherText")

    insider_name = ", ".join(owner_names) if owner_names else "Unknown Insider"
    insider_cik = owner_ciks[0] if owner_ciks else ""
    role_summary = _build_role_summary(
        is_director=is_director,
        is_officer=is_officer,
        officer_title=officer_title,
        is_ten_percent_owner=is_ten_percent_owner,
        is_other=is_other,
        other_text=other_text,
    )
    doc_10b51 = _parse_bool(_node_text(root, "aff10b5One"))

    acc_nodash = accession_number.replace("-", "")
    if issuer_cik and filing_xml_url:
        xml_filename = filing_xml_url.rsplit("/", 1)[-1]
        canonical_cik = str(int(issuer_cik))
        filing_xml_url = f"{SEC_ARCHIVES_BASE}/{canonical_cik}/{acc_nodash}/{xml_filename}"
        sec_filing_index_url = (
            f"{SEC_ARCHIVES_BASE}/{canonical_cik}/{acc_nodash}/{accession_number}-index.htm"
        )

    rows: list[dict[str, Any]] = []
    tx_nodes = root.findall("nonDerivativeTable/nonDerivativeTransaction")
    for idx, tx in enumerate(tx_nodes):
        code = _node_text(tx, "transactionCoding/transactionCode").upper()
        if not code:
            continue

        tx_date = _node_text(tx, "transactionDate/value") or period_of_report or filing_date
        security_title = _node_text(tx, "securityTitle/value") or "Common Stock"
        shares = _parse_float(_node_text(tx, "transactionAmounts/transactionShares/value"))
        price = _parse_float(_node_text(tx, "transactionAmounts/transactionPricePerShare/value"))
        acq_disp = _node_text(
            tx, "transactionAmounts/transactionAcquiredDisposedCode/value"
        ).upper()
        shares_after = _parse_float(
            _node_text(tx, "postTransactionAmounts/sharesOwnedFollowingTransaction/value")
        )
        ownership_nature = (
            _node_text(tx, "ownershipNature/directOrIndirectOwnership/value").upper() or "D"
        )
        indirect_nature = _node_text(tx, "ownershipNature/natureOfOwnership/value")

        shares_val = round(shares, 4) if shares is not None else 0.0
        price_val = round(price, 4) if price is not None else None
        total_value_usd = (
            round(shares_val * price_val, 2) if (shares is not None and price_val is not None) else 0.0
        )

        rows.append(
            {
                "id": f"{accession_number}-{idx + 1}",
                "accessionNumber": accession_number,
                "filingDate": filing_date,
                "periodOfReport": period_of_report,
                "issuerCik": issuer_cik,
                "issuerName": issuer_name,
                "ticker": ticker or "N/A",
                "insiderName": insider_name,
                "insiderCik": insider_cik,
                "isDirector": is_director,
                "isOfficer": is_officer,
                "officerTitle": officer_title,
                "isTenPercentOwner": is_ten_percent_owner,
                "roleSummary": role_summary,
                "securityTitle": security_title,
                "transactionCode": code,
                "transactionLabel": TRANSACTION_CODE_LABELS.get(code, f"Form 4 Code {code}"),
                "acquiredDisposedCode": acq_disp,
                "transactionDate": tx_date,
                "shares": shares_val,
                "pricePerShare": price_val,
                "totalValueUsd": total_value_usd,
                "sharesOwnedAfter": round(shares_after, 4) if shares_after is not None else None,
                "ownershipNature": ownership_nature,
                "indirectNature": indirect_nature,
                "isRule10b51Plan": doc_10b51,
                "filingXmlUrl": filing_xml_url,
                "secFilingIndexUrl": sec_filing_index_url,
            }
        )

    return rows


def build_analytics(
    transactions: list[dict[str, Any]],
    total_filings_parsed: int,
    updated_at_utc: str | None = None,
) -> dict[str, Any]:
    """Compute aggregate metrics, cluster buys, top buys, and final payload."""
    if updated_at_utc is None:
        updated_at_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    sorted_tx = sorted(
        transactions,
        key=lambda row: (
            row.get("filingDate") or "",
            row.get("transactionDate") or "",
            float(row.get("totalValueUsd") or 0.0),
        ),
        reverse=True,
    )

    buys = [row for row in sorted_tx if row.get("transactionCode") == "P"]
    sells = [row for row in sorted_tx if row.get("transactionCode") == "S"]

    buys_usd = round(sum(float(row.get("totalValueUsd") or 0.0) for row in buys), 2)
    sells_usd = round(sum(float(row.get("totalValueUsd") or 0.0) for row in sells), 2)
    buy_sell_ratio = round(buys_usd / sells_usd, 4) if sells_usd > 0 else None

    # Group open-market purchases ('P') by ticker (or issuerCik fallback when N/A)
    cluster_groups: dict[str, dict[str, Any]] = defaultdict(
        lambda: {
            "ticker": "",
            "issuerName": "",
            "issuerCik": "",
            "insiderKeys": set(),
            "insiders": [],
            "transactionCount": 0,
            "totalShares": 0.0,
            "totalValueUsd": 0.0,
            "latestDate": "",
        }
    )

    for row in buys:
        raw_ticker = (row.get("ticker") or "").strip().upper()
        issuer_cik = (row.get("issuerCik") or "").strip()
        group_key = raw_ticker if raw_ticker not in INVALID_TICKERS else f"CIK:{issuer_cik}"
        if not group_key:
            continue

        group = cluster_groups[group_key]
        group["ticker"] = raw_ticker or "N/A"
        if not group["issuerName"] and row.get("issuerName"):
            group["issuerName"] = row["issuerName"]
        if not group["issuerCik"] and issuer_cik:
            group["issuerCik"] = issuer_cik

        insider_key = (row.get("insiderCik") or row.get("insiderName") or "").strip().upper()
        if insider_key and insider_key not in group["insiderKeys"]:
            group["insiderKeys"].add(insider_key)
            group["insiders"].append(
                {
                    "insiderName": row.get("insiderName", ""),
                    "roleSummary": row.get("roleSummary", ""),
                }
            )

        group["transactionCount"] += 1
        group["totalShares"] = round(group["totalShares"] + float(row.get("shares") or 0.0), 4)
        group["totalValueUsd"] = round(
            group["totalValueUsd"] + float(row.get("totalValueUsd") or 0.0), 2
        )
        tx_date = row.get("transactionDate") or row.get("filingDate") or ""
        if tx_date > group["latestDate"]:
            group["latestDate"] = tx_date

    cluster_buys: list[dict[str, Any]] = []
    for group in cluster_groups.values():
        distinct_count = len(group["insiderKeys"])
        if distinct_count >= 2:
            cluster_buys.append(
                {
                    "ticker": group["ticker"],
                    "issuerName": group["issuerName"],
                    "issuerCik": group["issuerCik"],
                    "distinctInsidersCount": distinct_count,
                    "insiders": group["insiders"],
                    "transactionCount": group["transactionCount"],
                    "totalShares": group["totalShares"],
                    "totalValueUsd": group["totalValueUsd"],
                    "latestDate": group["latestDate"],
                }
            )

    cluster_buys.sort(
        key=lambda item: (item["distinctInsidersCount"], item["totalValueUsd"]),
        reverse=True,
    )

    top_buys = sorted(
        buys,
        key=lambda row: (float(row.get("totalValueUsd") or 0.0), row.get("transactionDate") or ""),
        reverse=True,
    )[:20]

    return {
        "updatedAtUtc": updated_at_utc,
        "source": "SEC EDGAR EFTS search-index & Form 4 XML",
        "totalFilingsParsed": total_filings_parsed,
        "totalTransactions": len(sorted_tx),
        "openMarketBuysCount": len(buys),
        "openMarketBuysUsd": buys_usd,
        "openMarketSellsCount": len(sells),
        "openMarketSellsUsd": sells_usd,
        "buySellRatio": buy_sell_ratio,
        "clusterBuyTickers": cluster_buys,
        "topBuys": top_buys,
        "transactions": sorted_tx,
    }


def _extract_hit_targets(hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    targets: list[dict[str, Any]] = []
    seen_adsh: set[str] = set()

    for hit in hits:
        hit_id = hit.get("_id", "")
        src = hit.get("_source", {})
        adsh = src.get("adsh") or (hit_id.split(":", 1)[0] if ":" in hit_id else "")
        xml_name = hit_id.split(":", 1)[1] if ":" in hit_id else ""
        if not adsh or not xml_name.lower().endswith(".xml"):
            continue
        if adsh in seen_adsh:
            continue
        seen_adsh.add(adsh)

        ciks = [str(c).strip() for c in src.get("ciks", []) if str(c).strip().isdigit()]
        if not ciks:
            continue

        targets.append(
            {
                "accessionNumber": adsh,
                "accNodash": adsh.replace("-", ""),
                "xmlName": xml_name,
                "filingDate": src.get("file_date") or src.get("period_ending") or "",
                "ciks": list(dict.fromkeys(reversed(ciks))),
            }
        )

    return targets


def fetch_live_form4_dataset(limit: int = DEFAULT_FETCH_LIMIT) -> dict[str, Any]:
    """Fetch up to `limit` live Form 4 XML filings from SEC EDGAR and aggregate."""
    headers = {
        "User-Agent": SEC_USER_AGENT,
        "Accept-Encoding": "gzip, deflate",
    }
    limiter = RateLimiter(MIN_REQUEST_INTERVAL_SEC)
    transactions: list[dict[str, Any]] = []
    filings_parsed = 0
    targets: list[dict[str, Any]] = []

    with httpx.Client(headers=headers, timeout=25.0, follow_redirects=True) as client:
        page_from = 0
        while len(targets) < limit:
            limiter.wait()
            query_url = f"{EFTS_SEARCH_URL}?forms=4&from={page_from}&size=60"
            resp = client.get(query_url, headers={"Accept": "application/json"})
            resp.raise_for_status()
            payload = resp.json()
            hits = payload.get("hits", {}).get("hits", [])
            if not hits:
                break
            new_targets = _extract_hit_targets(hits)
            existing_adsh = {t["accessionNumber"] for t in targets}
            for item in new_targets:
                if item["accessionNumber"] not in existing_adsh:
                    targets.append(item)
                    existing_adsh.add(item["accessionNumber"])
            if len(hits) < 20:
                break
            page_from += len(hits)
            if page_from >= 200:
                break

        for target in targets[:limit]:
            adsh = target["accessionNumber"]
            acc_nodash = target["accNodash"]
            xml_name = target["xmlName"]
            filing_date = target["filingDate"]

            xml_bytes: bytes | None = None
            resolved_xml_url = ""
            resolved_index_url = ""

            for cik in target["ciks"]:
                cik_int = str(int(cik))
                xml_url = f"{SEC_ARCHIVES_BASE}/{cik_int}/{acc_nodash}/{xml_name}"
                index_url = f"{SEC_ARCHIVES_BASE}/{cik_int}/{acc_nodash}/{adsh}-index.htm"
                limiter.wait()
                try:
                    xml_resp = client.get(xml_url)
                    if xml_resp.status_code == 200 and b"<ownershipDocument" in xml_resp.content:
                        xml_bytes = xml_resp.content
                        resolved_xml_url = xml_url
                        resolved_index_url = index_url
                        break
                except httpx.HTTPError:
                    continue

            if xml_bytes is None:
                continue

            filings_parsed += 1
            parsed_rows = parse_form4_xml(
                xml_content=xml_bytes,
                accession_number=adsh,
                filing_date=filing_date,
                filing_xml_url=resolved_xml_url,
                sec_filing_index_url=resolved_index_url,
            )
            transactions.extend(parsed_rows)

    return build_analytics(transactions=transactions, total_filings_parsed=filings_parsed)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch live SEC EDGAR Form 4 insider trades.")
    parser.add_argument(
        "--limit",
        type=int,
        default=DEFAULT_FETCH_LIMIT,
        help="Maximum number of recent Form 4 XML filings to fetch (default: 45).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "data" / "insider_trades.json",
        help="Destination JSON path (default: data/insider_trades.json).",
    )
    args = parser.parse_args(argv)

    limit = max(1, min(args.limit, 100))
    dataset = fetch_live_form4_dataset(limit=limit)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(dataset, indent=2) + "\n", encoding="utf-8")

    summary = {
        "output": str(args.output),
        "updatedAtUtc": dataset["updatedAtUtc"],
        "totalFilingsParsed": dataset["totalFilingsParsed"],
        "totalTransactions": dataset["totalTransactions"],
        "openMarketBuysCount": dataset["openMarketBuysCount"],
        "openMarketBuysUsd": dataset["openMarketBuysUsd"],
        "openMarketSellsCount": dataset["openMarketSellsCount"],
        "openMarketSellsUsd": dataset["openMarketSellsUsd"],
        "clusterBuyTickersCount": len(dataset["clusterBuyTickers"]),
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
