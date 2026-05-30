import traceback

import boto3
import json
import logging
import os
import smtplib
from ad_api.base import Marketplaces as AD_Marketplace
import constants
from botocore.config import Config
from collections import defaultdict
from datetime import datetime
from dotenv import load_dotenv
from models import *
from ad_api.api.reports import Reports
from ad_api.api.attribution import Attribution
from ad_api.api.exports import Exports
from ad_api.base.client import Client
from ad_api.api import Invoices
from sp_api.base.marketplaces import Marketplaces as SP_Marketplace
from sqlalchemy import create_engine, update, insert
from sqlalchemy.engine import Engine
from sqlalchemy.future import Connection
from sqlalchemy.orm import sessionmaker, Session
from sqlalchemy import create_engine, text
import string

load_dotenv()

db_user = os.environ['user']
db_passw = os.environ['password']
db_host = os.environ['host']
db_port = os.environ['port']
database = os.environ['database']

db_string = "mysql+mysqlconnector://{}:{}@{}:{}/{}"

lambda_client = boto3.client('lambda',
                             aws_access_key_id=os.environ.get('ACCESS_KEY'),
                             aws_secret_access_key=os.environ.get('SECRET_KEY'),
                             region_name=os.environ.get('REGION_NAME', 'us-east-1'),
                             config=Config(read_timeout=900))

# sentry_sdk.init(
#     dsn="https://f55681af2560420494b6c7bb60652218@o1302750.ingest.sentry.io/4505035096784896",
#
#     # Set traces_sample_rate to 1.0 to capture 100%
#     # of transactions for performance monitoring.
#     # We recommend adjusting this value in production.
#     traces_sample_rate=1.0
# )

IS_TESTING = False
sp_country_to_marketplace = {
    "A39IBJ37TRP1C6": SP_Marketplace.AU,
    "A2Q3Y263D00KWC": SP_Marketplace.BR,
    "A2EUQ1WTGCTBG2": SP_Marketplace.CA,
    "A13V1IB3VIYZZH": SP_Marketplace.FR,
    "A1PA6795UKMFR9": SP_Marketplace.DE,
    "A21TJRUUN4KGV": SP_Marketplace.IN,
    "APJ6JRA9NG5V4": SP_Marketplace.IT,
    "A1VC38T7YXB528": SP_Marketplace.JP,
    "A1AM78C64UM0Y8": SP_Marketplace.MX,
    "A1805IZSGTT6HS": SP_Marketplace.NL,
    "A1C3SOZRARQ6R3": SP_Marketplace.PL,
    "A19VAU5U5O7RUS": SP_Marketplace.SG,
    "A1RKKUPIHCS9HS": SP_Marketplace.ES,
    "A2NODRKZP88ZB9": SP_Marketplace.SE,
    "A33AVAJ2PDY3EV": SP_Marketplace.TR,
    "A2VIGQ35RCS4UG": SP_Marketplace.AE,
    "A1F83G8C2ARO7P": SP_Marketplace.UK,
    "ATVPDKIKX0DER": SP_Marketplace.US,
}

ad_country_to_marketplace = {
    "A39IBJ37TRP1C6": AD_Marketplace.AU,
    "A2Q3Y263D00KWC": AD_Marketplace.BR,
    "A2EUQ1WTGCTBG2": AD_Marketplace.CA,
    "A13V1IB3VIYZZH": AD_Marketplace.FR,
    "A1PA6795UKMFR9": AD_Marketplace.DE,
    "APJ6JRA9NG5V4": AD_Marketplace.IT,
    "A1VC38T7YXB528": AD_Marketplace.JP,
    "A1AM78C64UM0Y8": AD_Marketplace.MX,
    "A1805IZSGTT6HS": AD_Marketplace.NL,
    "A19VAU5U5O7RUS": AD_Marketplace.SG,
    "A1RKKUPIHCS9HS": AD_Marketplace.ES,
    "A2VIGQ35RCS4UG": AD_Marketplace.AE,
    "A1F83G8C2ARO7P": AD_Marketplace.UK,
    "ATVPDKIKX0DER": AD_Marketplace.US,
    "A21TJRUUN4KGV": AD_Marketplace.IN,
}

campaign_report_mapping = {
    **dict.fromkeys(
        [
            constants.SD_CAMPAIGN, "SPONSORED_DISPLAY", constants.SB_CAMPAIGN, "SPONSORED_BRANDS",
            constants.SBV_CAMPAIGN, constants.SP_CAMPAIGN, "SPONSORED_PRODUCTS", "sponsoredProducts"
        ],
        Reports
    ),
    constants.ST_CAMPAIGN: Client,
    constants.AA_CAMPAIGN: Attribution,
    constants.IN_CAMPAIGN: Invoices,
    "All Campaign List": Exports
}

PERFORMANCE_MATRIC = "Click-throughs,attributedDetailPageViewsClicks14d,attributedAddToCartClicks14d,attributedPurchases14d,unitsSold14d,attributedSales14d,attributedTotalDetailPageViewsClicks14d,attributedTotalAddToCartClicks14d,attributedTotalPurchases14d,totalUnitsSold14d,totalAttributedSales14d,brb_bonus_amount,kindleEditionNormalizedPagesRead14d,kindleEditionNormalizedPagesRoyalties14d"
PRODUCT_MATRIC = "attributedDetailPageViewsClicks14d,attributedAddToCartClicks14d,attributedPurchases14d,unitsSold14d,attributedSales14d,brandHaloDetailPageViewsClicks14d,brandHaloAttributedAddToCartClicks14d,brandHaloAttributedPurchases14d,brandHaloUnitsSold14d,brandHaloAttributedSales14d,attributedNewToBrandPurchases14d,attributedNewToBrandUnitsSold14d,attributedNewToBrandSales14d,brandHaloNewToBrandPurchases14d,brandHaloNewToBrandUnitsSold14d,brandHaloNewToBrandSales14d,kindleEditionNormalizedPagesRead14d,kindleEditionNormalizedPagesRoyalties14d"

sponsor_event = {
    "sponsoredProducts",
    "SPONSORED_PRODUCTS",
    "SPONSORED_BRANDS", 
    "SPONSORED_DISPLAY",
    "SPONSORED_TELEVISION"
}

key_mapping = {
    "date": "report_date",

    "eCPAddToCart": "e_cp_add_to_cart",
    "eCPBrandSearch": "e_cp_brand_search",
    "newToBrandECPDetailPageView": "new_to_brand_ecp_detail_page_view",

    "attributedSales1dSameSKU": "attributed_sales_1d_same_sku",
    "attributedSales7dSameSKU": "attributed_sales_7d_same_sku",
    "attributedSales14dSameSKU": "attributed_sales_14d_same_sku",
    "attributedSales30dSameSKU": "attributed_sales_30d_same_sku",
    
    "attributedConversions1dSameSKU": "attributed_conversions_1d_same_sku",
    "attributedConversions7dSameSKU": "attributed_conversions_7d_same_sku",
    "attributedConversions14dSameSKU": "attributed_conversions_14d_same_sku",
    "attributedConversions30dSameSKU": "attributed_conversions_30d_same_sku",
    
    "attributedUnitsOrdered1dOtherSKU": "attributed_units_ordered1d_other_sku",
    "attributedUnitsOrdered7dOtherSKU": "attributed_units_ordered7d_other_sku",
    "attributedUnitsOrdered14dOtherSKU": "attributed_units_ordered14d_other_sku",
    "attributedUnitsOrdered30dOtherSKU": "attributed_units_ordered30d_other_sku",
}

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
            return SP_Marketplace.IN
        if country == "uae":
            return SP_Marketplace.AE
        if country == "germany":
            return SP_Marketplace.DE
        if country == "poland":
            return SP_Marketplace.PL
        if country == "spain":
            return SP_Marketplace.ES
        if country == "france":
            return SP_Marketplace.FR
        if country == "italy":
            return SP_Marketplace.IT
        if country == "netherlands":
            return SP_Marketplace.NL
        if country == "sweden":
            return SP_Marketplace.SE
        if country == "turkey":
            return SP_Marketplace.TR
        if country == "uk":
            return SP_Marketplace.UK
        if country == "australia":
            return SP_Marketplace.AU
        if country == "japan":
            return SP_Marketplace.JP
        if country == "singapore":
            return SP_Marketplace.SG
        if country == "usa":
            return SP_Marketplace.US
        if country == "brazil":
            return SP_Marketplace.BR
        if country == "canada":
            return SP_Marketplace.CA
        if country == "mexico":
            return SP_Marketplace.MX
    except Exception as e:
        logging.info('Exception happened in get_marketplace function: %s', e)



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



def log_exception_in_sentry(e: Exception) -> None:
    """
    This function logs the exception to Sentry.io dashboard for real time monitoring
    @param e: Exception object
    @return: None
    """
    pass
    # sentry_sdk.capture_exception(e)


def create_session(engine: Connection) -> Session:
    """
    This function creates the session object for the given sqlalchemy engine
    @param engine: sqlalchemy engine object
    @return: session object
    """
    session = sessionmaker(bind=engine)
    return session()


def close_connections(session: Session, engine: Engine) -> None:
    """Closes database session and engine objects"""
    session.flush()
    engine.dispose()


def log_errors(session: Session, event_id, event_name, error):
    """
        This function saves the errors in one table

        Args:
            session (obj): sqlalchemy object of user database
            event_id (int): ID of event in MySQL DB
            event_name (str): name of the event
            error (str): error that was encountered

        Returns:
            Nothing
    """
    try:
        logging.info("inside log_errors function")
        error = str(error).replace("'", "")

        session.execute(insert(UserSystemEventLog).
                        values(system_event_process_id=event_id,
                               event_name=event_name,
                               error_message=error,
                               created_at=datetime.now().timestamp(),
                               updated_at=datetime.now().timestamp()))
        session.commit()
        # send_error_mail(error)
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
        elif event_type == constants.SHIPMENT_REPORT:
            credential_type = constants.SP_CREDENTIALS
        else:
            return False

        if get_detail:
            sql = f"SELECT credential_details FROM user_credentials WHERE credential_type = '{credential_type}' AND " \
                  f"marketplace_id = '{marketplace_id}'"
        else:
            sql = f"SELECT id, credential_details FROM user_credentials WHERE credential_type = '{credential_type}' " \
                  f"AND marketplace_id in ('{marketplace_id}', NULL)"

        user_credentials = engine.execute(text(sql)).fetchone()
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
        logging.info("Exception happened in get_user_credentials function: %s", e)
        return False


def connect_to_db(username: str = None, password: str = None, host: str = None, port: str = None,
                  db_name: str = None) -> create_engine:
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
        if not username:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, database),
                                 pool_pre_ping=True).connect()
        else:
            return create_engine(db_string.format(username, password, host, port, db_name),
                                 pool_pre_ping=True).connect()
    except Exception as e:
        logging.info("Exception happened in connect_to_db function: %s", e)
        print("Exception happened in connect_to_db function: %s", e)
        traceback.print_exc()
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
                SELECT users.id, user.pending_reports, user.db_name, rds_credentials.hostname,
                       rds_credentials.username, rds_credentials.password 
                FROM user 
                INNER JOIN rds_credentials 
                ON user.rds_credential_id = rds_credentials.id 
                WHERE user.pending_reports > 0 AND 
                      user.user_status = 0 
                ORDER BY user.updated_at
            """)).fetchall()
        else:
            return engine.execute(text(f"""
                SELECT users.id, users.pending_reports, users.db_name, rds_credentials.hostname,
                       rds_credentials.username, rds_credentials.password 
                FROM users
                INNER JOIN rds_credentials 
                ON users.rds_credential_id = rds_credentials.id 
                WHERE users.id = 2
            """)).fetchall()
    except Exception as e:
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return False

    # def get_users_with_pending_events(session: Session) -> list:
    """
        This function returns the user objects where pending reports are present

        Args:
            session: SQLAlchemy object of master database

        Returns:
            user tuple where pending reports > 0
    """
    try:
        if not IS_TESTING:
            return session.query(User.id,
                                 User.pending_reports,
                                 User.db_name,
                                 RDSCredential.hostname,
                                 RDSCredential.username,
                                 RDSCredential.password) \
                .join(RDSCredential) \
                .filter(User.pending_reports > 0) \
                .order_by(User.updated_at).all()
        else:
            return session.query(User.id,
                                 User.pending_reports,
                                 User.db_name,
                                 RDSCredential.hostname,
                                 RDSCredential.username,
                                 RDSCredential.password) \
                .join(RDSCredential) \
                .filter(User.id == 2).all()
    except Exception as e:
        traceback.print_exc()
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return []


def get_all_users(session: Session) -> list:
    """
        This function returns all the user objects

        Args:
            session: SQLAlchemy object of master database

        Returns:
            all users sql object
    """
    try:
        if not IS_TESTING:
            return session.query(User.id,
                                 User.days_of_inventory,
                                 User.db_name,
                                 RDSCredential.hostname,
                                 RDSCredential.username,
                                 RDSCredential.password) \
                .join(RDSCredential) \
                .order_by(User.updated_at).all()
        else:
            return session.query(User.id,
                                 User.days_of_inventory,
                                 User.db_name,
                                 RDSCredential.hostname,
                                 RDSCredential.username,
                                 RDSCredential.password) \
                .join(RDSCredential) \
                .filter(User.id == 2).all()
    except Exception as e:
        logging.info("Exception happened in get_users_with_pending_events function: %s", e)
        return []


def update_system_event_table(session: Session, updated_values: dict, where_condition: dict) -> None:
    stmt = update(SystemEventProcesses).where(
        *[
            getattr(SystemEventProcesses, key) == value for key, value in where_condition.items()
        ]
    ).values(**updated_values)

    session.execute(stmt)
    session.commit()


def update_pending_reports_count(session: Session, user_id: int, pending_count: int) -> None:
    """
    Updates the pending reports count in db

    @param session: session object of the master database
    @param user_id: user id to update the pending report count of
    @param pending_count: pending report count
    @return: None
    """
    session.execute(update(User).
                    where(User.id == user_id).
                    values(pending_reports=pending_count))


# create_brands_dict &  create_brands_dict_asin brand coloum is not used when used this coloum added replace in this function brand_id to brand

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
        cogs = engine.execute(text(f"""SELECT sku, item_cog FROM order_report_data WHERE marketplace_id='{marketplace_id}' AND 
        brand_id IS 
        NOT NULL GROUP BY sku""")).fetchall()
        if cogs:
            return defaultdict(str, dict(cogs))
        return defaultdict(str, [])
    except Exception as e:
        print("Exception happened in create_cogs_dict function: ", e)
        return defaultdict(str, [])


def create_brands_dict(session: Session) -> dict:
    """
    This function creates the brands dictionary, required to sync brands id in product table

    @param session: SQLAlchemy object of user
    @return: brands dictionary in the following format
            {'sku_here': brand_id_here}
    """

    # change brand_id to brand when coloum added in table (get_merchant_listing_all_data)
    try:
        print("inside create_brands_dict function")
        brands_data = session.query(FBAAllListingData.seller_sku,
                                    FBAAllListingData.brand_id) \
            .filter(FBAAllListingData.brand_id is not None) \
            .group_by(FBAAllListingData.seller_sku).all()

        return {sku: int(brand) if brand else None for sku, brand in brands_data}
    except Exception as e:
        print("Exception happened in create_brands_dict function: ", e)
        return {}


def create_brands_dict_asin(session) -> dict:
    """
    This function creates the brands dictionary, required to sync brands id in product table

    @param session: SQLAlchemy object of user
    @return: brands dictionary in the following format
            {'asin_here': brand_id_here}
    """
    try:
        print("inside create_brands_dict_asin function")
        brands_data = session.query(FBAAllListingData.asin1,
                                    FBAAllListingData.brand) \
            .filter(FBAAllListingData.brand is not None) \
            .group_by(FBAAllListingData.seller_sku).all()

        return {asin: int(brand) for asin, brand in brands_data}
    except Exception as e:
        print("Exception happened in create_brands_dict_asin function: ", e)
        return {}


def create_vendors_dict(session: Session) -> dict:
    """
    This function creates the vendor dictionary, required to sync vendor id in product table

    @param session: SQLAlchemy object of user
    @return: vendors dictionary in the following format
            {'sku_here': vendor_id_here}
    """
    try:
        print("inside create_vendor_dict function")

        vendor_data = session.query(FBAAllListingData.seller_sku) \
            .group_by(FBAAllListingData.seller_sku).all()

        # return {sku: vendor for sku, in vendor_data}
    except Exception as e:
        print("Exception happened in create_vendor_dict function: ", e)
        return {}


def create_asins_dict(session: Session) -> dict:
    """
    This function creates the asins dictionary, required to sync asins in financial report table

    @param session: SQLAlchemy object of user
    @return: asins dictionary in the following format
            {'sku_here': asin_here}
    """
    try:
        print("inside create_asin_dict function")

        asin_data = session.query(FBAAllListingData.seller_sku,
                                  FBAAllListingData.asin1) \
            .filter(FBAAllListingData.asin1 is not None) \
            .group_by(FBAAllListingData.seller_sku).all()

        return {sku: asin for sku, asin in asin_data}
    except Exception as e:
        print("Exception happened in create_asins_dict function: ", e)
        return {}


def find_brand_id(asin: str, sku: str, asin_brands_dict: dict, sku_brands_dict: dict):
    """
    This function finds the brand id using asin or sku

    @param asin: asin
    @param sku: sku
    @param asin_brands_dict: asin to brands dictionary
    @param sku_brands_dict: sku to brands dictionary
    @return: brand id
    """
    if sku in sku_brands_dict:
        return sku_brands_dict[sku]
    elif asin in asin_brands_dict:
        return asin_brands_dict[asin]
    else:
        return None


def remove_special_chars(data):
    """
        This function remove the special characters from the data

        Args:
            data (str): data to remove the special characters from

        Returns:
            data without any special characters
    """
    try:
        return data.translate(str.maketrans('', '', string.punctuation))
    except ValueError:
        pass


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

        return engine.execute(text("SELECT COUNT(id) FROM system_event_processes WHERE event_status IN ('PENDING', "
                              "'IN_PROGRESS')")).fetchone()[0]
    except Exception as e:
        logging.info("Failed to get count of pending reports %s", e)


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
            engine.execute(text(f"UPDATE users SET pending_reports = {user['pending_events']}, updated_at ="
                           f" {datetime.now().timestamp()} WHERE id = {user['record_id']}"))
        return True
    except Exception as e:
        logging.info("Exception happened in update_pending_events_count function: %s", e)
        return False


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
        engine.execute(text(f"UPDATE system_event_processes SET event_status = '{status}', updated_at ="
                       f" {datetime.now().timestamp()} WHERE id = {event_id}"))
    except Exception as e:
        logging.info('Exception happened in update_record_event_status function: %s', e)
