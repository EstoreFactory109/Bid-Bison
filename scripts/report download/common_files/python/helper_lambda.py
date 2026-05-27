import constants
import json
import logging
import os
import string
from collections import defaultdict
from contextlib import suppress
from datetime import datetime, timedelta
from dotenv import load_dotenv
from sp_api.base.marketplaces import Marketplaces
from sqlalchemy import create_engine, insert, update, delete, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.orm.session import Session

load_dotenv()

db_user = os.environ['user']
db_passw = os.environ['password']
db_host = os.environ['host']
db_port = os.environ['port']
database = os.environ['database']

db_string = "mysql+mysqlconnector://{}:{}@{}:{}/{}"


def update_record_time_taken(engine: Session, event_details: dict, time_taken: float, event_id: int):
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
        print('inside update_record_time_taken function')
        engine.execute(
            text("UPDATE system_event_processes SET event_details = :details, execution_time = :time WHERE id = :id"),
            {"details": json.dumps(event_details), "time": round(time_taken, 2), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_record_time_taken function: ', e)


def update_record_event_details(engine: Session, event_details: dict, status: int, event_id: int):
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
        print('inside update_record_event_details function')
        engine.execute(
            text("UPDATE system_event_processes SET status = :status, event_details = :details, updated_at = :ts WHERE id = :id"),
            {"status": str(status), "details": json.dumps(event_details), "ts": datetime.now().timestamp(), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_record_event_details function: ', e)


def update_record_tries(engine: Session, status: str, event_id: int):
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
        print('inside update_record_tries function')
        engine.execute(
            text("UPDATE system_event_processes SET event_status = :status, retry_count = retry_count + 1, updated_at = :ts WHERE id = :id"),
            {"status": status, "ts": datetime.now().timestamp(), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_record_tries function: ', e)


def update_user(engine: Session, idx: int, status: int = None):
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
        print('inside update_user function')
        if status is not None:
            engine.execute(
                text("UPDATE users SET updated_at = :ts, user_status = :status WHERE id = :id"),
                {"ts": datetime.now().timestamp(), "status": status, "id": idx},
            )
        else:
            engine.execute(
                text("UPDATE users SET updated_at = :ts WHERE id = :id"),
                {"ts": datetime.now().timestamp(), "id": idx},
            )
    except Exception as e:
        print('Exception happened in update_user function: ', e)


def update_record_event_status(engine: Session, status: str, event_id: int):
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
        print('inside update_record_event_status function')
        engine.execute(
            text("UPDATE system_event_processes SET event_status = :status, updated_at = :ts WHERE id = :id"),
            {"status": status, "ts": datetime.now().timestamp(), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_record_event_status function: ', e)


def update_record_status(engine: Session, status: int, event_id: int):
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
        print('inside update_record_status function')
        engine.execute(
            text("UPDATE system_event_processes SET status = :status, updated_at = :ts WHERE id = :id"),
            {"status": status, "ts": datetime.now().timestamp(), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_record_status function: ', e)


def log_errors(engine: Session, event_id: int, event_name: str, error: str):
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
        print('inside log_errors function')
        now = datetime.now().timestamp()
        engine.execute(
            text("INSERT INTO user_system_event_log (system_event_process_id, event_name, error_message, created_at, updated_at) VALUES (:event_id, :event_name, :error, :ts1, :ts2)"),
            {"event_id": event_id, "event_name": event_name, "error": str(error), "ts1": now, "ts2": now},
        )
    except Exception as e:
        print('Exception happened in log_errors function: ', e)


def get_user_credentials(engine: Session, event_type: str, marketplace_id: str, get_detail: bool = False) -> tuple:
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
        print('inside get_user_credentials function')
        if event_type == constants.SP_REPORT:
            credential_type = constants.SP_CREDENTIALS
        elif event_type == constants.ADVERTISING_REPORT:
            credential_type = constants.ADVERTISING_CREDENTIALS
        elif event_type == constants.FINANCIAL_REPORT:
            credential_type = constants.FINANCIAL_CREDENTIALS
        elif event_type == constants.CATALOG_REPORT:
            credential_type = constants.SP_CREDENTIALS
        else:
            return tuple()

        if get_detail:
            user_credentials = engine.execute(
                text("SELECT credential_details FROM user_credentials WHERE credential_type = :ctype AND marketplace_id = :mid"),
                {"ctype": credential_type, "mid": marketplace_id},
            ).fetchone()
        else:
            user_credentials = engine.execute(
                text("SELECT id, credential_details FROM user_credentials WHERE credential_type = :ctype AND marketplace_id IN (:mid, NULL)"),
                {"ctype": credential_type, "mid": marketplace_id},
            ).fetchone()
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
        print("Exception happened in get_user_credentials function: ", e)
        return tuple()


def connect_to_db(username: str = None, password: str = None, host: str = None,
                  port: str = None, db_name: str = None) -> create_engine:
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
        print("db_string --- : ", db_string.format(db_user, "***", db_host, db_port, database))
        if not username:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, database), pool_pre_ping=True)
        else:
            return create_engine(db_string.format(username, password, host, port, db_name), pool_pre_ping=True)
    except Exception as e:
        print("Exception happened in connect_to_db function: ", e)
        return False


def create_brands_dict(engine: Session, marketplace_id: str) -> defaultdict:
    """
        This function creates the brands dictionary, required to sync brands id in product table

        Args:
            engine: SQLAlchemy object of user
            marketplace_id: marketplace id of the seller

        Returns:
            brands dictionary in the following format
            {'sku_here': brand_id_here}
    """
    try:
        brands = engine.execute(
            text("SELECT sku, brand_id FROM sku_data WHERE marketplace_id = :mid AND brand IS NOT NULL GROUP BY sku"),
            {"mid": marketplace_id},
        ).fetchall()
        if brands:
            return defaultdict(str, dict(brands))
        return defaultdict(str, [])
    except Exception as e:
        print("Exception happened in create_brands_dict function: ", e)
        return defaultdict(str, [])


def create_cogs_dict(engine: Session, marketplace_id: str) -> defaultdict:
    """
        This function creates the COGs dictionary, required to sync cog in returns table

        Args:
            engine: SQLAlchemy object of user
            marketplace_id: marketplace id of the seller

        Returns:
            brands dictionary in the following format
            {'sku_here': brand_id_here}
    """
    try:
        cogs = engine.execute(
            text("SELECT sku, cogs FROM sku_data WHERE marketplace_id = :mid AND brand IS NOT NULL GROUP BY sku"),
            {"mid": marketplace_id},
        ).fetchall()
        if cogs:
            return defaultdict(str, dict(cogs))
        return defaultdict(str, [])
    except Exception as e:
        print("Exception happened in create_cogs_dict function: ", e)
        return defaultdict(str, [])


def get_pending_reports(engine: Session) -> int:
    """
        This function saves the total time taken by the event

        Args:
            engine (obj): sqlalchemy object of user database

        Returns:
            count for the pending reports
    """
    try:
        print('inside get_pending_reports function')
        return engine.execute("""SELECT COUNT(id) FROM system_event_processes WHERE event_status IN ('PENDING', 
        'IN_PROGRESS')""").fetchone()[0]
    except Exception as e:
        print("Failed to get count of pending reports: ", e)


def update_updated_at_time(engine: Session, event_id: int):
    """
        This function updates the event time

        Args:
            engine (obj): sqlalchemy object of user database
            event_id (int): ID of the user in DB

        Returns:
            Nothing
    """
    try:
        print('inside update_updated_at_time function')
        engine.execute(
            text("UPDATE system_event_processes SET updated_at = :ts WHERE id = :id"),
            {"ts": datetime.now().timestamp(), "id": event_id},
        )
    except Exception as e:
        print('Exception happened in update_updated_at_time function: ', e)


def remove_special_chars(data):
    """
        This function remove the special characters from the data

        Args:
            data (str): data to remove the special characters from

        Returns:
            data without any special characters
    """
    try:
        if data:
            # return data.translate(str.maketrans('', '', string.punctuation))
            return data.replace("'", r"\'")
        return ''
    except ValueError:
        pass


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
        if country == "united kingdom":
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
        return Marketplaces.US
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