"""
Test script: verifies that Amazon credentials work and a report can be created.
Does NOT require deploying or running Lambda.

Tests:
  1. DB connection
  2. Credentials fetch
  3. Amazon LWA token exchange (refresh_token -> access_token)
  4. Report creation via Amazon Advertising API
  5. Report status polling until COMPLETED

Run from the schedulers directory:
    cd scripts/schedulers
    python test_report_creation.py
"""
import json
import os
import sys
import time
from datetime import datetime

import requests as req
from dotenv import load_dotenv
from sqlalchemy import text

load_dotenv()
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from adv_helper import connect_to_db, get_user_credentials
import constants

TARGET_USER_ID = 181

# ── helpers ──────────────────────────────────────────────────────────────────

def get_adv_endpoint(marketplace_id):
    US = {'ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2', 'A1AM78C64UM0Y8', 'A2Q3Y263D00KWC'}
    FE = {'A1VC38T7YXB528', 'A39IBJ37TRP1C6', 'A19VAU5U5O7RUS', 'APJ6JRA9NG5V4'}
    if marketplace_id in US:
        return 'https://advertising-api.amazon.com'
    if marketplace_id in FE:
        return 'https://advertising-api-fe.amazon.com'
    return 'https://advertising-api-eu.amazon.com'


def get_lwa_token(refresh_token, client_id, client_secret):
    resp = req.post('https://api.amazon.com/auth/o2/token', data={
        'grant_type': 'refresh_token',
        'refresh_token': refresh_token,
        'client_id': client_id,
        'client_secret': client_secret,
    }, timeout=30)
    if resp.status_code == 200:
        return resp.json().get('access_token', '')
    print(f"  LWA error {resp.status_code}: {resp.text[:300]}")
    return ''


def create_report(access_token, client_id, profile_id, marketplace_id, event_date):
    """Create a minimal spCampaigns report to verify the API works."""
    endpoint = get_adv_endpoint(marketplace_id)
    date_str = str(event_date)[:10]  # keep as YYYY-MM-DD for v3 API
    body = {
        "name": f"test-spCampaigns-{date_str}",
        "startDate": date_str,
        "endDate": date_str,
        "configuration": {
            "adProduct": "SPONSORED_PRODUCTS",
            "groupBy": ["campaign"],
            "columns": ["campaignId", "campaignName", "impressions", "clicks", "cost"],
            "reportTypeId": "spCampaigns",
            "timeUnit": "DAILY",
            "format": "GZIP_JSON",
        }
    }
    headers = {
        'Content-Type': 'application/vnd.createasyncreportrequest.v3+json',
        'Authorization': f'Bearer {access_token}',
        'Amazon-Advertising-API-ClientId': client_id,
        'Amazon-Advertising-API-Scope': str(profile_id),
    }
    url = f'{endpoint}/reporting/reports'
    print(f"  POST {url}")
    resp = req.post(url, json=body, headers=headers, timeout=30)
    print(f"  Response {resp.status_code}: {resp.text[:400]}")
    if resp.status_code in (200, 202):
        return resp.json().get('reportId', '')
    return ''


def check_status(access_token, client_id, profile_id, marketplace_id, report_id):
    endpoint = get_adv_endpoint(marketplace_id)
    headers = {
        'Authorization': f'Bearer {access_token}',
        'Amazon-Advertising-API-ClientId': client_id,
        'Amazon-Advertising-API-Scope': str(profile_id),
    }
    resp = req.get(f'{endpoint}/reporting/reports/{report_id}', headers=headers, timeout=30)
    if resp.status_code == 200:
        data = resp.json()
        return data.get('status', ''), data.get('location') or data.get('url', '')
    print(f"  Status check error {resp.status_code}: {resp.text[:200]}")
    return 'ERROR', ''


# ── main ─────────────────────────────────────────────────────────────────────

def main():
    print("=" * 60)
    print("Amazon Advertising API - pipeline test")
    print("=" * 60)

    # Step 1: DB
    print("\n[1/5] Connecting to master DB...")
    master_engine = connect_to_db()
    if not master_engine:
        print("  FAIL: could not connect to master DB")
        return

    user = master_engine.execute(text(
        f"SELECT id, db_name FROM users WHERE id = {TARGET_USER_ID}"
    )).fetchone()
    if not user:
        print(f"  FAIL: user {TARGET_USER_ID} not found")
        return
    user_id, db_name = user
    print(f"  OK: user={user_id}, db={db_name}")

    # Step 2: tenant DB + event
    print("\n[2/5] Connecting to tenant DB and fetching a PENDING event...")
    user_engine = connect_to_db(
        os.environ.get('DB_USER'), os.environ.get('DB_PASSWORD'),
        os.environ.get('DB_HOST'), '3306', db_name
    )
    if not user_engine:
        print("  FAIL: could not connect to tenant DB")
        return

    event = user_engine.execute(text("""
        SELECT id, event_date, event_details, marketplace_id
        FROM system_event_processes
        WHERE event_status = 'PENDING'
          AND event_type   = 'Advertising Report'
          AND status       = 1
          AND retry_count  < 3
        ORDER BY id
        LIMIT 1
    """)).fetchone()
    if not event:
        print("  FAIL: no PENDING Advertising Report events found")
        print("  Run: UPDATE system_event_processes SET status=1")
        print("       WHERE event_type='Advertising Report' AND event_status='PENDING';")
        return

    event_id, event_date, event_details_raw, marketplace_id = event
    event_details = json.loads(event_details_raw) if event_details_raw else {}
    campaign_type = event_details.get('campaign_type', 'sponsoredProducts')
    report_name   = event_details.get('record_type',   'spCampaigns')
    report_id_db  = event_details.get('report_id',     '')
    print(f"  OK: event_id={event_id}, date={event_date}, campaign={campaign_type}, report={report_name}")
    print(f"      marketplace_id={marketplace_id}, existing report_id='{report_id_db}'")

    # Step 3: credentials
    print("\n[3/5] Fetching credentials from tenant DB...")
    creds = get_user_credentials(user_engine, constants.ADVERTISING_REPORT, marketplace_id)
    if not creds:
        print(f"  FAIL: no Advertising-API credentials for marketplace_id={marketplace_id}")
        return
    cred_id, refresh_token, client_id, client_secret, profile_id, access_token_db, region = creds
    print(f"  OK: profile_id={profile_id}, client_id={client_id[:12]}...")

    # Step 4: get fresh access token
    print("\n[4/5] Exchanging refresh_token for access_token via Amazon LWA...")
    access_token = get_lwa_token(refresh_token, client_id, client_secret)
    if not access_token:
        print("  FAIL: token exchange failed — check refresh_token/client_id/client_secret")
        return
    print(f"  OK: access_token={access_token[:30]}...")

    # Step 5: create report
    print("\n[5/5] Creating test report via Amazon Advertising API...")
    report_id = create_report(access_token, client_id, profile_id, marketplace_id, event_date)
    if not report_id:
        print("  FAIL: report creation failed — see response above")
        return
    print(f"  OK: report_id={report_id}")

    # Bonus: poll for completion (up to 5 minutes)
    print("\n[+] Polling for report completion (up to 5 min)...")
    for i in range(30):
        time.sleep(10)
        status, location = check_status(access_token, client_id, profile_id, marketplace_id, report_id)
        elapsed = (i + 1) * 10
        print(f"  [{elapsed}s] status={status}")
        if status in ('COMPLETED', 'SUCCESS'):
            print(f"\n  Report URL: {location[:100]}")
            break
        if status in ('FAILED', 'ERROR'):
            print("  Report generation FAILED on Amazon's side")
            break
    else:
        print("  Report not completed within 5 min (Amazon may take longer for large date ranges)")

    print()
    print("=" * 60)
    if report_id and status in ('COMPLETED', 'SUCCESS'):
        print("ALL STEPS PASSED — deploy the Lambda and the full pipeline will work.")
    elif report_id:
        print("Credentials and report creation work. Deploy the Lambda to complete the pipeline.")
    else:
        print("Check the errors above before deploying.")
    print("=" * 60)


if __name__ == '__main__':
    main()
