"""
Local Lambda runner for report_download_adv.

Replicates what main_adv_api.py does (fetch users → build payload) but calls
lambda_handler() directly instead of invoking AWS Lambda.  No deployment needed.

Usage:
    cd scripts/schedulers
    python run_lambda_local.py                # process all users
    python run_lambda_local.py --user 181     # single user only
    python run_lambda_local.py --event 95     # single event id only

Requirements (pip install once):
    pip install python-amazon-ad-api python-selling-partner-api \
                sqlalchemy mysql-connector-python boto3 requests python-dotenv
"""

import argparse
import json
import os
import sys
import time
import traceback
from datetime import date, datetime
from pathlib import Path

# ── 1. load .env first so all env vars are available ─────────────────────────
from dotenv import load_dotenv

_script_dir = Path(__file__).resolve().parent
load_dotenv(_script_dir / '.env')

# ── 2. bridge scheduler env-var names → Lambda env-var names ─────────────────
# helper.py (common_files) reads ACCESS_KEY / SECRET_KEY at module level.
# The scheduler .env uses AWS_ACCESS_KEY / AWS_SECRET_KEY.
os.environ.setdefault('ACCESS_KEY', os.environ.get('AWS_ACCESS_KEY', 'dummy'))
os.environ.setdefault('SECRET_KEY', os.environ.get('AWS_SECRET_KEY', 'dummy'))
os.environ.setdefault('REGION_NAME', os.environ.get('REGION_NAME', 'us-east-1'))

# ── 3. add Lambda source dirs to sys.path ────────────────────────────────────
_repo_root = _script_dir.parent
_common_python = _repo_root / 'report download' / 'common_files' / 'python'
_lambda_dir = _repo_root / 'report download' / 'report_download_adv'

for _p in [str(_common_python), str(_lambda_dir)]:
    if _p not in sys.path:
        sys.path.insert(0, _p)

# ── 4. import Lambda handler (pulls in helper, constants, models, ad_api …) ──
try:
    from lambda_function import lambda_handler
except ImportError as e:
    print(f"\nImport error: {e}")
    print("\nInstall missing packages with:")
    print("  pip install python-amazon-ad-api python-selling-partner-api \\")
    print("              sqlalchemy mysql-connector-python boto3 requests python-dotenv")
    sys.exit(1)

# adv_helper provides connect_to_db / get_user_credentials for the scheduler layer
from adv_helper import connect_to_db, get_user_credentials
import constants


# ── helpers ──────────────────────────────────────────────────────────────────

def get_users(master_engine, user_id=None):
    from sqlalchemy import text
    if user_id:
        sql = f"SELECT id, pending_reports, db_name FROM users WHERE id = {user_id}"
    else:
        sql = """
            SELECT id, pending_reports, db_name FROM users
            WHERE pending_reports > 0 AND user_status = 0
            ORDER BY updated_at
        """
    return master_engine.execute(text(sql)).fetchall()


def get_pending_adv_events(user_engine, event_id=None):
    from sqlalchemy import text
    if event_id:
        sql = f"""
            SELECT id, event_date, event_name, event_type, event_details,
                   retry_count, marketplace, marketplace_id
            FROM system_event_processes WHERE id = {event_id}
        """
    else:
        # Only pick up one event at a time (same as production scheduler)
        sql = f"""
            SELECT id, event_date, event_name, event_type, event_details,
                   retry_count, marketplace, marketplace_id
            FROM system_event_processes
            WHERE event_status = 'PENDING'
              AND event_type   = '{constants.ADVERTISING_REPORT}'
              AND status       = 1
              AND retry_count  < 3
            ORDER BY priority, id ASC
            LIMIT 1
        """
    return user_engine.execute(text(sql)).fetchall()


def mark_in_progress(user_engine, event_id):
    from sqlalchemy import text
    user_engine.execute(text(f"""
        UPDATE system_event_processes
        SET event_status = 'IN_PROGRESS', updated_at = {int(datetime.now().timestamp())}
        WHERE id = {event_id}
    """))


# ── main ─────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--user',  type=int, help='Target a single user id')
    parser.add_argument('--event', type=int, help='Target a single event id (implies --user is ignored for DB lookup)')
    args = parser.parse_args()

    print("=" * 60)
    print("Local Lambda runner — report_download_adv")
    print(f"Started: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 60)

    master_engine = connect_to_db()
    if not master_engine:
        print("FAIL: could not connect to master DB")
        return

    # If a specific event was given, we need to find which user owns it
    if args.event and not args.user:
        from sqlalchemy import text
        row = master_engine.execute(text(
            "SELECT id, db_name FROM users WHERE pending_reports >= 0 LIMIT 100"
        )).fetchall()
        # We'll try every user until we find the event — for simplicity just
        # require --user when --event is used
        print("When using --event, also pass --user <user_id>")
        return

    users = get_users(master_engine, args.user)
    if not users:
        print("No users with pending reports found.")
        return

    for user_record_id, pending_reports, db_name in users:
        print(f"\n── User {user_record_id} (db={db_name}, pending={pending_reports}) ──")

        user_engine = connect_to_db(
            os.environ.get('DB_USER'), os.environ.get('DB_PASSWORD'),
            os.environ.get('DB_HOST'), '3306', db_name
        )
        if not user_engine:
            print("  FAIL: could not connect to tenant DB, skipping")
            continue

        try:
            # Keep picking up events until none left for this user
            while True:
                events = get_pending_adv_events(user_engine, args.event)
                if not events:
                    print("  No more PENDING Advertising Report events.")
                    break

                for (event_id, event_date, event_name, event_type,
                     event_details_raw, retry_count, marketplace_name,
                     marketplace_id) in events:

                    event_details = json.loads(event_details_raw) if event_details_raw else {}
                    campaign_type = event_details.get('campaign_type', '')
                    report_name   = event_details.get('record_type', '')
                    report_id     = event_details.get('report_id', '')
                    is_search_term = event_details.get('is_search_term')

                    if is_search_term:
                        report_name = 'search_term'

                    print(f"\n  Event {event_id}: {event_name} / {report_name} / {event_date}")
                    print(f"  marketplace={marketplace_id}, report_id='{report_id}', retry={retry_count}")

                    credentials = get_user_credentials(user_engine, event_type, marketplace_id)
                    if not credentials:
                        print("  SKIP: no credentials found for this marketplace")
                        continue

                    cred_id, refresh_token, client_id, client_secret, \
                        profile_id, access_token, region = credentials

                    # Mark IN_PROGRESS (same as production)
                    mark_in_progress(user_engine, event_id)

                    # Build the exact payload the scheduler sends to Lambda
                    payload = {
                        "event_date":      str(event_date),
                        "user_id":         user_record_id,
                        "system_event_id": event_id,
                        "username":        os.environ.get('DB_USER'),
                        "password":        os.environ.get('DB_PASSWORD'),
                        "host":            os.environ.get('DB_HOST'),
                        "port":            3306,
                        "db_name":         db_name,
                        "marketplace_id":  marketplace_id,
                        "marketplace_name": marketplace_name,
                        "event_details":   event_details,
                        "event_name":      event_name,
                        "retry_count":     retry_count,
                        "client_id":       client_id,
                        "client_secret":   client_secret,
                        "profile_id":      profile_id,
                        "refresh_token":   refresh_token,
                        "campaign_type":   campaign_type,
                        "report_name":     report_name,
                        "report_id":       report_id,
                    }

                    print(f"  → Calling lambda_handler locally...")
                    t0 = time.time()
                    try:
                        result = lambda_handler(payload, None)
                        elapsed = time.time() - t0
                        print(f"  ✓ lambda_handler returned: {result} ({elapsed:.1f}s)")
                    except Exception as e:
                        elapsed = time.time() - t0
                        print(f"  ✗ lambda_handler raised after {elapsed:.1f}s: {e}")
                        traceback.print_exc()
                        # Poisoned DB connection pool — recreate engine before next iteration
                        try:
                            user_engine.dispose()
                        except Exception:
                            pass
                        user_engine = connect_to_db(
                            os.environ.get('DB_USER'), os.environ.get('DB_PASSWORD'),
                            os.environ.get('DB_HOST'), '3306', db_name
                        )
                        if not user_engine:
                            print("  FAIL: could not reconnect to tenant DB, stopping user")
                            break

                    # If targeting a single event, stop after processing it
                    if args.event:
                        return

                    # Small pause between events (same as production)
                    time.sleep(2)

        finally:
            user_engine.dispose()

        time.sleep(3)

    print("\n" + "=" * 60)
    print(f"Done: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 60)


if __name__ == '__main__':
    main()
