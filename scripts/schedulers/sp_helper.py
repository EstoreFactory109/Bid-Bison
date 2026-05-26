import json
import constants
import logging
import os
from datetime import datetime, date
from dotenv import load_dotenv
from sqlalchemy import create_engine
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
                    filename='{}_main_sp_api.log'.format(
                        date.today()),
                    filemode='a',
                    format='%(asctime)s - %(levelname)s - %(message)s')

LOGGER = logging.getLogger("main_sp_api")


def update_record_time_taken(engine, event_details, time_taken, event_id):
    """
        This function saves the total time taken by the event

        Args:
            engine (obj): sqlalchemy object of user database
            event_details (dict): event detail column value
            time_taken (float): int time in seconds
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        logging.info('inside update_record_time_taken function')
        engine.execute(f"""UPDATE system_event_processes SET event_details='{json.dumps(event_details)}', 
        execution_time={round(time_taken, 2)} WHERE id={event_id}""")
    except Exception as e:
        logging.info('Exception happened in update_record_time_taken function: %s', e)


def update_record_event_details(engine, event_details, status, event_id):
    """
        This function updates the event_details column of the event

        Args:
            engine (obj): sqlalchemy object of user database
            event_details (dict): event detail column value
            status (int): 0 (no report_id generated) or 1 (report_id generated)
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        logging.info('inside update_record_event_details function')
        engine.execute(f"""UPDATE system_event_processes SET status='{status}', event_details=
        '{json.dumps(event_details)}', updated_at={datetime.now().timestamp()} WHERE id={event_id}""")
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
        logging.info('inside update_record_tries function')
        engine.execute(f"UPDATE system_event_processes SET event_status = '{status}', retry_count = retry_count + 1, "
                       f"updated_at = {datetime.now().timestamp()} WHERE id = {event_id}")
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
        logging.info("Inside update_user function")

        if status is not None:
            engine.execute(f'UPDATE users SET updated_at = {datetime.now().timestamp()}, user_status = {status} '
                           f'WHERE id = {idx}')
        else:
            engine.execute(f'UPDATE users SET updated_at = {datetime.now().timestamp()} WHERE id = {idx}')
    except Exception as e:
        logging.info('Exception happened in update_user function: %s', e)


def update_record_event_status(engine, status, event_id):
    """
        This function updates the event_status column

        Args:
            engine (obj): sqlalchemy session object of user database
            status (str): Can be any of the followings - PENDING, IN_PROGRESS, DONE, FAILED, IN_QUEUE, CANCELLED
            event_id (int): ID of event in MySQL DB

        Returns:
            Nothing
    """
    try:
        logging.info('inside update_record_event_status function')
        engine.execute(f"UPDATE system_event_processes SET event_status = '{status}', updated_at ="
                       f" {datetime.now().timestamp()} WHERE id = {event_id}")
    except Exception as e:
        traceback.print_exc()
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
        logging.info('inside update_record_status function')
        engine.execute(f"UPDATE system_event_processes SET status = {status}, updated_at ="
                       f" {datetime.now().timestamp()} WHERE id = {event_id}")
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

        engine.execute(f"""INSERT INTO user_system_event_log (user_id, event_name, event_type, error_message, created_at, 
        updated_at) VALUES ('{event_id}', '{event_name}', 'Keepa API', '{error}', {datetime.now().timestamp()},
         {datetime.now().timestamp()})""")
    except Exception as e:
        logging.info('Exception happened in log_errors function: %s', e)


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
        logging.info('inside get_user_credentials function')
        if event_type == constants.SP_REPORT:
            credential_type = constants.SP_CREDENTIALS
        elif event_type == constants.ADVERTISING_REPORT:
            credential_type = constants.ADVERTISING_CREDENTIALS
        elif event_type == constants.FINANCIAL_REPORT:
            credential_type = constants.FINANCIAL_CREDENTIALS
        elif event_type == constants.CATALOG_REPORT:
            credential_type = constants.SP_CREDENTIALS
        else:
            return False

        if get_detail:
            sql = f"SELECT credential_details FROM user_credentials WHERE credential_type = '{credential_type}' AND " \
                  f"marketplace_id = '{marketplace_id}'"
        else:
            sql = f"SELECT id, credential_details FROM user_credentials WHERE credential_type = '{credential_type}' " \
                  f"AND marketplace_id in ('{marketplace_id}', NULL)"

        user_credentials = engine.execute(sql).fetchone()
        if user_credentials:
            if get_detail:
                return json.loads(user_credentials[0])

            user_cred_details = json.loads(user_credentials[1])

            if credential_type == constants.SP_CREDENTIALS:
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


def connect_to_db(username=None, password=None, host=None, port=None, db_name=None):
    """
        Connect to master and user db

        Args:
            username (str): optional. Required only if need an object for the user database
            password (str): optional. Required only if need an object for the user database
            host (str): optional. Required only if need an object for the user database
            port (int): optional. Required only if need an object for the user database
            db_name (str): optional. Required only if need an object for the user database

        Returns:
            SQLAlchemy object for the DB
    """
    try:
        logging.info('inside connect_to_db function')
        if not db_name:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, database), pool_pre_ping=True)
        else:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, db_name), pool_pre_ping=True)
    except Exception as e:
        traceback.print_exc()
        logging.info("Exception happened in connect_to_db function: %s", e)
        return False


def get_all_users(engine):
    """
        This function returns all the user objects

        Args:
            engine: SQLAlchemy object of master database

        Returns:
            all users sql object
    """
    try:
        return engine.execute(f"""SELECT users.id, users.pending_reports, users.db_name, 
        rds_credentials.hostname, rds_credentials.username, rds_credentials.password, users.updated_at FROM users 
        INNER JOIN rds_credentials ON users.rds_credential_id = rds_credentials.id""").fetchall()
    except Exception as e:
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return False


def get_users_with_pending_events(engine):
    """
        This function returns the user objects where pending reports are present.

        Matches the same selection criteria used by adv_helper so that the SP
        scheduler participates in the same round-robin rotation:
          - pending_reports > 0   (work exists)
          - user_status = 0       (not currently being processed by another scheduler)
          - ORDER BY updated_at   (oldest-touched user goes first — round-robin)

        Args:
            engine: SQLAlchemy object of master database

        Returns:
            user tuple where pending reports > 0
    """
    try:
        logging.info('inside get_users_with_pending_events function')
        if not IS_TESTING:
            return engine.execute(f"""
            SELECT users.id, users.pending_reports, users.db_name,
                   "" AS hostname, "" AS username, "" AS password,
                   users.updated_at
            FROM users
            WHERE users.pending_reports > 0
              AND users.user_status = 0
            ORDER BY users.updated_at ASC
            """).fetchall()
        else:
            return engine.execute(f"""
            SELECT users.id, users.pending_reports, users.db_name,
                   "" AS hostname, "" AS username, "" AS password,
                   users.updated_at
            FROM users
            WHERE users.id = 2""").fetchall()

    except Exception as e:
        traceback.print_exc()
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return False


def reset_stuck_sp_events(engine, stuck_minutes=30):
    """
    Watchdog: reset SP API Report events stuck IN_PROGRESS beyond `stuck_minutes`.
    Mirrors reset_stuck_events() in adv_helper.py but scoped to SP reports.

    Args:
        engine:        SQLAlchemy engine for the *tenant* database.
        stuck_minutes: How long IN_PROGRESS must last before being reset.

    Returns:
        Number of rows reset (0 if none).
    """
    try:
        result = engine.execute(f"""
            UPDATE system_event_processes
            SET event_status = 'PENDING',
                retry_count  = retry_count + 1,
                note         = CONCAT(
                                   COALESCE(note, ''),
                                   ' | auto-reset from IN_PROGRESS at ',
                                   NOW()
                               ),
                updated_at   = UNIX_TIMESTAMP()
            WHERE event_status = 'IN_PROGRESS'
              AND event_type   = '{constants.SP_REPORT}'
              AND updated_at   < UNIX_TIMESTAMP() - {int(stuck_minutes) * 60}
              AND retry_count  < 3
        """)
        count = result.rowcount if result else 0
        if count:
            logging.warning(
                "reset_stuck_sp_events: reset %d stuck SP IN_PROGRESS event(s) (threshold=%dm)",
                count, stuck_minutes
            )
        return count
    except Exception as e:
        logging.error("reset_stuck_sp_events failed: %s", e)
        return 0


def update_pending_events_count(engine, user_pending_events_list):
    """
        This function updates the pending reports count after the end of one user batch request completes

        Args:
            engine: sqlalchelmy object of the master database
            user_pending_events_list: list of pending events with keys of record_id, pending_events

        Returns:
            returns True if the pending_reports count is updated successfully or False if not
    """
    try:
        logging.info('inside update_pending_events_count function')
        for user in user_pending_events_list:
            engine.execute(f"UPDATE users SET pending_reports = {user['pending_events']}, updated_at ="
                           f" {datetime.now().timestamp()} WHERE id = {user['record_id']}")
        return True
    except Exception as e:
        logging.info("Exception happened in update_pending_events_count function: %s", e)
        return False


def get_pending_reports(engine):
    """
        This function saves the total time taken by the event

        Args:
            engine (obj): sqlalchemy object of user database

        Returns:
            count for the pending reports
    """
    try:
        logging.info('inside get_pending_reports function')

        return engine.execute("SELECT COUNT(id) FROM system_event_processes WHERE event_status IN ('PENDING', "
                              "'IN_PROGRESS')").fetchone()[0]
    except Exception as e:
        logging.info("Failed to get count of pending reports %s", e)
