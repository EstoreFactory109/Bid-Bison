import json
import os
from datetime import datetime, timedelta, date
from dotenv import load_dotenv
from sp_api.base import Marketplaces
from sqlalchemy import create_engine, text
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
import traceback

load_dotenv()

db_user = os.environ['user']
db_passw = os.environ['password']
db_host = os.environ['host']
db_port = os.environ['port']
database = os.environ['database']

db_string = "mysql+mysqlconnector://{}:{}@{}:{}/{}"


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
        if not db_name:
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, database), pool_pre_ping=True)
        else:
            # return create_engine(db_string.format(username, password, host, port, db_name), pool_pre_ping=True)
            return create_engine(db_string.format(db_user, db_passw, db_host, db_port, db_name), pool_pre_ping=True)
    except Exception as e:
        print("Exception happened in connect_to_db function: ", e)
        return False


def get_all_user(engine):
    try:
        result = engine.execute(
            text("""SELECT id, name, db_name, email, name FROM users WHERE status='1'"""))
        return result.fetchall()
    except Exception as e:
        print("Exception happened in get_all_user function: ", e)


def get_credentials(engine, marketplace_id):
    try:
        result = engine.execute(
            text("SELECT credential_details, marketplace, marketplace_id, region FROM user_credentials WHERE credential_type='SP-API' AND marketplace_id=:mid"),
            {"mid": marketplace_id},
        )
        return result.fetchall()
    except Exception as e:
        print("Exception happened in get_credentials function: ", e)


def get_ads_credentials(engine, marketplace_id):
    try:
        result = engine.execute(
            text("SELECT credential_details, marketplace, marketplace_id, region FROM user_credentials WHERE credential_type='Advertising-API' AND marketplace_id=:mid"),
            {"mid": marketplace_id},
        )
        return result.fetchall()
    except Exception as e:
        print("Exception happened in get_ads_credentials function: ", e)


def get_asin(engine, marketplace_id):
    try:
        result = engine.execute(
            text("SELECT asin1, seller_sku, marketplace_id FROM product_report_data WHERE marketplace_id=:mid"),
            {"mid": marketplace_id},
        )
        return result.fetchall()
    except Exception as e:
        print("Exception happened in get_asin function: ", e)


def update_quantity(engine, quantity, seller_sku, stock_availability, marketplace_id):
    try:
        engine.execute(
            text("UPDATE product_report_data SET updated_at = :ts, stock_quantity = :qty, stock_availability = :avail WHERE seller_sku = :sku AND marketplace_id = :mid"),
            {"ts": datetime.now().timestamp(), "qty": quantity, "avail": stock_availability, "sku": seller_sku, "mid": marketplace_id},
        )
        return True
    except Exception as e:
        print("Exception happened in update_quantity function: ", e)


def update_ineligible_status(engine, ineligible_status, asin, sku):
    try:
        engine.execute(
            text("UPDATE product_report_data SET updated_at = :ts, ineligible_status = :status WHERE asin1 = :asin AND seller_sku = :sku"),
            {"ts": datetime.now().timestamp(), "status": ineligible_status, "asin": asin, "sku": sku},
        )
        return True
    except Exception as e:
        print("Exception happened in update_ineligible_status function: ", e)


def update_sales_price(engine, price, asin, seller_sku, marketplace_id):
    try:
        engine.execute(
            text("UPDATE product_report_data SET updated_at = :ts, new_price = :price WHERE asin1 = :asin AND seller_sku = :sku AND marketplace_id = :mid"),
            {"ts": datetime.now().timestamp(), "price": price, "asin": asin, "sku": seller_sku, "mid": marketplace_id},
        )
        return True
    except Exception as e:
        print("Exception happened in update_sales_price function: ", e)


def non_ad_update(engine, asin, sku, no_ad):
    try:
        engine.execute(
            text("UPDATE product_report_data SET updated_at = :ts, is_non_advertised = :no_ad WHERE asin1 = :asin AND seller_sku = :sku"),
            {"ts": datetime.now().timestamp(), "no_ad": no_ad, "asin": asin, "sku": sku},
        )
        return True
    except Exception as e:
        print("Exception happened in non_ad_update function: ", e)


def details(data):
    for d in data:
        return dict(d.items())


def get_marketplace_obj(marketplace_id):
    if marketplace_id == 'A2Q3Y263D00KWC':
        return Marketplaces.BR
    elif marketplace_id == 'A2EUQ1WTGCTBG2':
        return Marketplaces.CA
    elif marketplace_id == 'A1AM78C64UM0Y8':
        return Marketplaces.MX
    elif marketplace_id == 'ATVPDKIKX0DER':
        return Marketplaces.US
    elif marketplace_id == 'A2VIGQ35RCS4UG':
        return Marketplaces.AE
    elif marketplace_id == 'A1PA6795UKMFR9':
        return Marketplaces.DE
    elif marketplace_id == 'A1RKKUPIHCS9HS':
        return Marketplaces.ES
    elif marketplace_id == 'A13V1IB3VIYZZH':
        return Marketplaces.FR
    elif marketplace_id == 'A1F83G8C2ARO7P':
        return Marketplaces.UK
    elif marketplace_id == 'APJ6JRA9NG5V4':
        return Marketplaces.IT
    elif marketplace_id == 'A1805IZSGTT6HS':
        return Marketplaces.NL
    elif marketplace_id == 'A19VAU5U5O7RUS':
        return Marketplaces.SG
    elif marketplace_id == 'A39IBJ37TRP1C6':
        return Marketplaces.AU
    elif marketplace_id == 'A1VC38T7YXB528':
        return Marketplaces.JP
    return Marketplaces.US


def get_inactive_product(engine):
    try:
        result = engine.execute(
            text("""SELECT status,seller_sku,stock_quantity, asin1 FROM product_report_data"""))
        return result.fetchall()
    except Exception as e:
        print("Exception happened in get_asin function: ", e)


def group_by_marketplace_id(engine):
    try:
        result = engine.execute(
            text(f"""SELECT `marketplace_id` FROM `product_report_data` GROUP BY `marketplace_id`;"""))
        return result.fetchall()
    except Exception as e:
        print(e)


def pri_day_adv_prof(engine, date, types):
    current_date = datetime.strptime(date, '%Y-%m-%d')
    previous_date = current_date - timedelta(days=1)

    sql_q = engine.execute(
        f"""SELECT * FROM adv_performance_reduced where date='{previous_date.strftime('%Y-%m-%d')}' and advertising_type='{types}'""").fetchone()
    data = dict(sql_q)
    return data


def data_insert_history(engine, data):
    def serialize_dates(obj):
        """Helper function to convert datetime.date objects to strings."""
        if isinstance(obj, (date, datetime)):
            return obj.isoformat()
        raise TypeError(f"Type {type(obj)} not serializable")

    try:
        # Serialize json_data, converting date objects to strings
        data['json_data'] = json.dumps(data['json_data'], default=serialize_dates)

        # Prepare dynamic SQL query
        columns = ', '.join(data.keys())
        values = ', '.join(f"'{str(val)}'" for val in data.values())

        # Construct SQL query
        sql_q = f"""INSERT INTO recommendation_alerts_history ({columns})
                    VALUES ({values})
        """

        # Execute the query
        engine.execute(sql_q)
        print("Data inserted...")
        return True
    except Exception as e:
        print(f"Error: {e}")
        return False
    # try:
    #     sql_q = f"""INSERT INTO recommendation_alerts_history (`history_date`, `alert_type`, `previous_value`,`new_value`, `json_data`, `created_at`, `updated_at`, `column_name`)
    #             VALUES (
    #             '{data.get('history_date')}',
    #             '{data.get("alert_type")}',
    #             '{str(data.get("previous_value"))}',
    #             '{str(data.get("new_value"))}',
    #             '{json.dumps(data.get("json_data"))}',
    #             '{datetime.now().timestamp()}',
    #             '{datetime.now().timestamp()}',
    #             '{data.get("column_name")}'
    #             )
    #     """
    #     engine.execute(sql_q)
    #     print("data inserted...")
    #     return True
    # except Exception as e:
    #     print(e)
    #     return False


def mail_code(subject, body, mail_id):
    # Credentials must be set as Lambda environment variables — never hardcoded
    SMTP_SERVER   = os.environ.get('SMTP_HOST',     'email-smtp.us-east-1.amazonaws.com')
    SMTP_PORT     = int(os.environ.get('SMTP_PORT', '587'))
    EMAIL_USERNAME = os.environ.get('SMTP_USER_NAME', '')
    SENDER_EMAIL  = os.environ.get('SUPPORT_EMAIL',  'support@bidbison.com')
    SENDER_PASSWORD = os.environ.get('SMTP_PASSWORD', '')

    # SMTP_SERVER = 'smtp.gmail.com'
    # SMTP_PORT = 587
    # SENDER_EMAIL = 'pp4823020@gmail.com'
    # SENDER_PASSWORD = 'tiwlsaunzuxfcftb'
    # # RECIPIENT_EMAIL = ["cord4.aayush@gmail.com", "cord4.neela@gmail.com", mail_id, "umang@estorefactory.com]
    RECIPIENT_EMAIL = ["cord4.neela@gmail.com"]
    CC = ["umang@estorefactory.com"]
    # CC = ["cord4.aayush@gmail.com"]

    msg = MIMEMultipart()
    msg['From'] = SENDER_EMAIL
    msg['To'] = ', '.join(RECIPIENT_EMAIL)
    msg['Cc'] = ', '.join(CC)
    msg['Subject'] = subject
    all_recipients = RECIPIENT_EMAIL + CC

    # Attach the HTML body
    msg.attach(MIMEText(body, 'html'))

    # Connect to the SMTP server and send the email
    try:
        server = smtplib.SMTP(SMTP_SERVER, int(SMTP_PORT))
        server.starttls()  # Secure the connection
        server.login(EMAIL_USERNAME, SENDER_PASSWORD)
        # server.login(SENDER_EMAIL, SENDER_PASSWORD)
        server.sendmail(SENDER_EMAIL, all_recipients, msg.as_string())
        server.quit()
        print(f"Email sent successfully  {subject}")
    except Exception as e:
        print(f"Failed to send email: {e}")
#
#
# import imaplib
# import email
# from email.mime.multipart import MIMEMultipart
# from email.mime.text import MIMEText
#
#
# def read_unread_emails():
#     try:
#         IMAP_SERVER = "imap.gmail.com"
#         IMAP_PORT = 993
#         SENDER_EMAIL = 'pp4823020@gmail.com'
#         SENDER_PASSWORD = 'tiwlsaunzuxfcftb'
#
#         mail = imaplib.IMAP4_SSL(IMAP_SERVER, IMAP_PORT)
#         mail.login(SENDER_EMAIL, SENDER_PASSWORD)
#         mail.select('inbox')
#
#         status, messages = mail.search(None, 'UNSEEN')
#         mail_ids = messages[0].split()
#
#         for num in mail_ids:
#             status, msg_data = mail.fetch(num, '(RFC822)')
#             for response_part in msg_data:
#                 if isinstance(response_part, tuple):
#                     msg = email.message_from_bytes(response_part[1])
#                     subject = email.header.decode_header(msg["Subject"])[0][0]
#                     if isinstance(subject, bytes):
#                         subject = subject.decode()
#                     print(f"Unread Email: {subject}")
#
#         mail.close()
#         mail.logout()
#     except Exception as e:
#         print(f"Failed to read emails: {e}")
#
