import json
import logging
import os
from constants import *
from datetime import datetime, date
from dotenv import load_dotenv
from sp_api.base.marketplaces import Marketplaces
from sqlalchemy import create_engine, text
import traceback

load_dotenv()
db_user = os.environ['DB_USER']
db_passw = os.environ['DB_PASSWORD']
db_host = os.environ['DB_HOST']
db_port = os.environ['DB_PORT']
database = os.environ['DB_NAME']

db_string = "mysql+mysqlconnector://{}:{}@{}:{}/{}"

IS_TESTING = False


logging.basicConfig(level=logging.INFO,
                    filename='{}_main_adv_api.log'.format(
                        date.today()),
                    filemode='a',
                    format='%(asctime)s - %(levelname)s - %(message)s')

LOGGER = logging.getLogger("main_adv_api")


def update_record_time_taken(engine, event_details, time_taken, event_id):
    """
        This function saves the total time taken by the event

        Args:
            engine (obj): sqlalchemy object of user database
            event_details (dict): event detail column value
            time_taken (int): int time in seconds
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            UPDATE system_event_processes 
            SET event_details = '{json.dumps(event_details)}', 
                execution_time = {time_taken} 
            WHERE id = {event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in update_record_time_taken function: %s', e)


def update_record_event_details(engine, event_details, status, event_id):
    """
        This function updates the event_datails column of the event

        Args:
            engine (obj): sqlalchemy object of user database
            event_details (dict): event detail column value
            status (int): 0 (no report_id generated) or 1 (report_id generated)
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            UPDATE system_event_processes 
            SET status='{status}', 
                event_details='{json.dumps(event_details)}',
                updated_at={datetime.now().timestamp()} 
            WHERE id={event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in update_record_event_details function: %s', e)


def update_record_tries(engine, status, event_id):
    """
        This function saves the total time taken by the event

        Args:
            engine (obj): sqlalchemy object of user database
            status (str): Can be any of the followings - PENDING, IN_PROGRESS, DONE, FAILED, IN_QUEUE, CANCELLED
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            UPDATE system_event_processes 
            SET event_status='{status}', 
                retry_count=retry_count + 1, 
                updated_at={datetime.now().timestamp()} 
                WHERE id={event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in update_record_tries function: %s', e)


def update_user(engine, idx, status=None):
    """
        This function updates the user status and time

        Args:
            engine (obj): sqlalchemy object of user database
            idx (int): ID of the user in DB
            status (int): 0 or 1

        Returns:
            Nothing
    """
    try:
        logging.info("Updating user")
        if status is not None:
            sql = f"""
                UPDATE users 
                SET user_status={status}, 
                    updated_at={datetime.now().timestamp()} 
                WHERE id={idx}
            """
        else:    
            sql = f"""
                UPDATE users 
                SET updated_at={datetime.now().timestamp()} 
                WHERE id={idx}
            """
        engine.execute(text(sql))
    except Exception as e:
        logging.info('Exception happened in update_user function: %s', e)


def update_record_event_status(engine, status, event_id):
    """
        This function updates the event_status column

        Args:
            engine (obj): sqlalchemy object of user database
            status (str): Can be any of the followings - PENDING, IN_PROGRESS, DONE, FAILED, IN_QUEUE, CANCELLED
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            UPDATE system_event_processes 
            SET event_status='{status}', 
                updated_at={datetime.now().timestamp()} 
                WHERE id={event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in update_record_event_status function: %s', e)


def update_record_status(engine, status, event_id):
    """
        This function updates the status column

        Args:
            engine (obj): sqlalchemy object of user database
            status (int): 0 or 1
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            UPDATE system_event_processes 
            SET status={status}, 
                updated_at={datetime.now().timestamp()} 
            WHERE id={event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in update_record_status function: %s', e)


def log_errors(engine, event_id, event_name, error):
    """
        This function saves the errors in one table

        Args:
            engine (obj): sqlalchemy object of user database
            event_id (int): ID of event in MySQL DB
            event_name (str): name of the event
            error (str): error that was encountered

        Returns:
            Nothing
    """
    try:
        logging.info("inside log_errors function")
        error = str(error).replace("'", "")

        engine.execute(text(f"""
            INSERT INTO user_system_event_log (system_event_process_id, event_name, error_message, created_at, 
                        updated_at) 
            VALUES ('{event_id}', '{event_name}', '{error}', {datetime.now().timestamp()},
                   {datetime.now().timestamp()})
        """))
    except Exception as e:
        logging.info('Exception happened in log_errors function: %s', e)


def rollback_process(engine, table_name, event_id):
    """
        This function deletes the saved records from the table when any error occurs during the sync

        Args:
            engine (obj): sqlalchemy object of user database
            table_name (str): name of the table to delete the data from
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        engine.execute(text(f"""
            DELETE FROM {table_name} 
            WHERE system_event_process_id = {event_id}
        """))
    except Exception as e:
        logging.info('Exception happened in rollback_process function: %s', e)


def get_user_credentials(engine, event_type, marketplace_id, get_detail=False):
    """
        This function returns the user sp and advertisement credentials

        Args:
            engine (obj): sqlalchemy object of user database
            event_type (str): type of the event
            marketplace_id (str): marketplace id of the seller
            get_detail (bool): True if need only credential_details

        Returns:
            User credentials of the given type
    """
    try:

        if event_type in (SP_REPORT, FINANCIAL_REPORT, CATALOG_REPORT):
            credential_type = SP_CREDENTIALS
        elif event_type in (ADVERTISING_REPORT, SNAPSHOT_REPORT):
            print("event_type", event_type)
            credential_type = ADVERTISING_CREDENTIALS
            print("cred type", credential_type)
        else:
            return False

        if get_detail:
            sql = f"""
                SELECT credential_details 
                FROM user_credentials 
                WHERE credential_type='{credential_type}' AND 
                      marketplace_id='{marketplace_id}'
            """
        else:
            print("called else part of cred")
            sql = f"""
                SELECT id, credential_details 
                FROM user_credentials 
                WHERE credential_type='{credential_type}' AND 
                      marketplace_id in ('{marketplace_id}', NULL)
            """

        user_credentials = engine.execute(text(sql)).fetchone()
        if user_credentials:
            if get_detail:
                return json.loads(user_credentials[0])

            user_cred_details = json.loads(user_credentials[1])

            if credential_type == SP_CREDENTIALS:
                return user_credentials[0], user_cred_details['refresh_token'], user_cred_details['client_id'], \
                       user_cred_details['client_secret'], user_cred_details['secret_key'], user_cred_details[
                           'access_key'], user_cred_details['role_arn']
            else:
                return user_credentials[0], user_cred_details['refresh_token'], user_cred_details['client_id'], \
                       user_cred_details['client_secret'], user_cred_details['profile_id'], user_cred_details[
                           'access_token'], user_cred_details['region']
    except Exception as e:
        traceback.print_exc()
        logging.info("Exception happened in get_user_credentials function: %s", e)
        return False


def check_refresh_token_validity(adv_client, user_engine, cred_details, cred_id):
    """
        This function checks if the access token is valid or not

        Args:
            adv_client (obj): AdvertisingAPI Client
            user_engine (obj): SQLAlchemy object of user database
            cred_details (dict): dictionary of the user credentials
            cred_id (int): ID of the credentials record in MySQL DB

        Returns:
            Nothing
    """
    try:
        time_difference = datetime.now() - datetime.fromtimestamp(cred_details['access_token_expiry'])
        minutes = time_difference.total_seconds() / 60

        if minutes >= 45:
            logging.info("access token expired")
            access_token_response = adv_client.do_refresh_token()
            if access_token_response['success']:
                cred_details['access_token'] = access_token_response['response']
                cred_details['access_token_expiry'] = datetime.now().timestamp()
                user_engine.execute(f"""UPDATE user_credentials SET credential_details='{json.dumps(cred_details)}', 
                updated_at={datetime.now().timestamp()} WHERE id={cred_id}""")

    except Exception as e:
        logging.info("Exception happened in check_refresh_token_validity: %s", e)


def connect_to_db(username=None, password=None, host=None, port=None, db_name=None):
    """
        Connect to master and user db

        Args:
            username (str): optional. Required only if need an object for the user database
            password (str): optional. Required only if need an object for the user database
            host (str): optional. Required only if need an object for the user database
            port (str): optional. Required only if need an object for the user database
            db_name (str): optional. Required only if need an object for the user database

        Returns:
            SQLAlchemy object for the DB
    """
    try:
        if not db_name:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, database), pool_pre_ping=True)
        else:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, db_name), pool_pre_ping=True)
    except Exception as e:
        logging.info("Exception happened in connect_to_db function: %s", e)
        return False


def get_users_with_pending_events(engine):
    """
        This function returns the user objects where pending reports are present

        Args:
            engine: SQLAlchemy object of master database

        Returns:
            user tuple where pending reports > 0
    """
    try:
        if not IS_TESTING:
            return engine.execute(text(f"""
                select users.id, users.pending_reports, users.db_name, "" as hostname, "" as username, "" as password
                FROM users 
                WHERE users.pending_reports > 0 AND 
                      users.user_status = 0 
                ORDER BY users.updated_at
            """)).fetchall()
        else:
            return engine.execute(text(f"""
                select users.id, users.pending_reports, users.db_name, "" as hostname, "" as username, "" as password
                FROM users 
                WHERE users.id = 2
            """)).fetchall()
    except Exception as e:
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return False


def update_pending_events_count(master_engine, user_pending_events_list):
    """
        This function updates the pending reports count after the end of one user batch request completes

        Args:
            master_engine: sqlalchelmy object of the master database
            user_pending_events_list: list of pending events with keys of record_id, pending_events

        Returns:
            returns True if the pending_reports count is updated successfully or False if not
    """
    try:

        for user in user_pending_events_list:
            master_engine.execute(text(f"""
                UPDATE users 
                SET pending_reports={user['pending_events']}, 
                    updated_at={datetime.now().timestamp()} 
                WHERE id={user['record_id']}
            """))
        return True
    except Exception as e:
        logging.info("Exception happened in update_pending_events_count function: %s", e)
        return False


def get_pending_reports(user_engine):
    """
        This function saves the total time taken by the event

        Args:
            user_engine (obj): sqlalchemy object of user database

        Returns:
            count for the pending reports
    """
    try:
        return user_engine.execute(text("""
            SELECT COUNT(id) 
            FROM system_event_processes 
            WHERE event_status IN ('PENDING', 'IN_PROGRESS')
        """)).fetchone()[0]
    except ValueError:
        logging.info("Failed to get count of pending reports")


def get_marketplace(country):
    """
        This function returns the SP API marketplace object for the given country name

        Args:
            country (str): name of the country to get the object for

        Returns:
            SP API object for the given country
    """
    try:
        if country == "india":
            return Marketplaces.IN
        if country == "uae":
            return Marketplaces.AE
        if country == "germany":
            return Marketplaces.DE
        if country == "poland":
            return Marketplaces.PL
        if country == "spain":
            return Marketplaces.ES
        if country == "france":
            return Marketplaces.FR
        if country == "italy":
            return Marketplaces.IT
        if country == "netherlands":
            return Marketplaces.NL
        if country == "sweden":
            return Marketplaces.SE
        if country == "turkey":
            return Marketplaces.TR
        if country == "uk":
            return Marketplaces.UK
        if country == "australia":
            return Marketplaces.AU
        if country == "japan":
            return Marketplaces.JP
        if country == "singapore":
            return Marketplaces.SG
        if country == "usa":
            return Marketplaces.US
        if country == "brazil":
            return Marketplaces.BR
        if country == "canada":
            return Marketplaces.CA
        if country == "mexico":
            return Marketplaces.MX
    except Exception as e:
        logging.info('Exception happened in get_marketplace function: %s', e)


def clean_data(data: str) -> str:
    """
    This function escapes the quotes from the data

    :param data: data to remove the special characters from
    :return:  data with escaped quotes
    """
    try:
        return data.replace("'", "\\'").replace('"', '\\"')
    except ValueError:
        return ''



def remove_dots(string:str):
    try:

      string = string.replace(".", "")
      return string

    except ValueError:
        return ''


def reset_stuck_events(engine, event_type=None, event_name=None, stuck_minutes=30):
    """
    Watchdog: any event that has been IN_PROGRESS longer than `stuck_minutes`
    (default 30 min — safely beyond the max Lambda timeout of ~15 min) is
    reset to PENDING and its retry_count is incremented.

    This unblocks the IN_PROGRESS guard in the advertising and day-parting
    schedulers so a single crashed/timed-out Lambda cannot permanently freeze
    a user's event queue.

    Args:
        engine:        SQLAlchemy engine for the *tenant* database.
        event_type:    Optional – restrict reset to a specific event_type
                       (e.g. constants.ADVERTISING_REPORT).
        event_name:    Optional – restrict reset to a specific event_name
                       (e.g. 'Day Parting Execution').
        stuck_minutes: How long IN_PROGRESS must last before being reset.

    Returns:
        Number of rows reset (0 if none).
    """
    try:
        extra = ""
        if event_type:
            safe_type = str(event_type).replace("'", "")
            extra += f" AND event_type = '{safe_type}'"
        if event_name:
            safe_name = str(event_name).replace("'", "")
            extra += f" AND event_name = '{safe_name}'"

        result = engine.execute(text(f"""
            UPDATE system_event_processes
            SET event_status  = 'PENDING',
                retry_count   = retry_count + 1,
                note          = CONCAT(
                                    COALESCE(note, ''),
                                    ' | auto-reset from IN_PROGRESS at ',
                                    NOW()
                                ),
                updated_at    = UNIX_TIMESTAMP()
            WHERE event_status = 'IN_PROGRESS'
              AND updated_at   < UNIX_TIMESTAMP() - {int(stuck_minutes) * 60}
              AND retry_count  < 3
              {extra}
        """))
        count = result.rowcount if result else 0
        if count:
            logging.warning(
                "reset_stuck_events: reset %d stuck IN_PROGRESS event(s) "
                "(type=%s name=%s threshold=%dm)",
                count, event_type, event_name, stuck_minutes
            )
        return count
    except Exception as e:
        logging.error("reset_stuck_events failed: %s", e)
        return 0


