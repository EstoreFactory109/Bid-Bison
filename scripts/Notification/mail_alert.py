from datetime import datetime, date, timedelta
import json
import logging
import time
import requests
from requests_auth_aws_sigv4 import AWSSigV4
from sqlalchemy.exc import ResourceClosedError
from helper import *
import logging
import json


def map_data(to_value, ye_value):
    if to_value is None or ye_value is None:
        return None
    if to_value == ye_value:
        print("Today and yesterday values are same")
        return False
    return True


def map_other_data(today_data, yesterday_data):
    today_dict = {item['column_name']: item for item in today_data}
    yesterday_dict = {item['column_name']: item for item in yesterday_data}

    # # New entries
    # new_entries = [item for key, item in today_dict.items() if key not in yesterday_dict]
    #
    # # Removed entries
    # removed_entries = [item for key, item in yesterday_dict.items() if key not in today_dict]

    # Changed entries
    changed_entries = []
    for key, today_item in today_dict.items():
        if key in yesterday_dict:
            yesterday_item = yesterday_dict[key]
            if today_item['new_value'] != yesterday_item['new_value']:
                changed_entries.append({
                    "today_value": today_item['json_data'],
                    "yesterday_value": yesterday_item['json_data']
                })

    return changed_entries


def pop_keys_from_json(data, keys_to_remove):
    """
    Removes specified keys from the 'json_data' field of a dictionary.

    :param data: Dictionary containing a 'json_data' field (as a JSON string).
    :param keys_to_remove: List of keys to remove from the parsed JSON object.
    :return: Updated dictionary with keys removed from 'json_data'.
    """
    if "json_data" in data:
        # Parse the JSON string into a Python dictionary
        json_data = json.loads(data["json_data"])

        # Remove specified keys
        for key in keys_to_remove:
            json_data.pop(key, None)  # Use `pop` with `None` to avoid KeyError if the key is not present

        # Update the 'json_data' field with the cleaned dictionary
        data["json_data"] = json.dumps(json_data, indent=4)

    return data


def generate_html_table(today_data, yesterday_data, desired_order):
    table = """
            <table style="border-collapse: collapse; width: 100%; font-family: 'Lexend', sans-serif; font-size: 14px; margin: 20px 0; background-color: #fff; box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1); border-radius: 8px; overflow: hidden;">
                <thead style="background-color: rgb(76, 80, 76); color: #fff; text-align: left;">
                    <tr>
                        <th style="padding: 12px 15px; text-transform: uppercase; font-weight: bold; border-bottom: 1px solid #ddd;">Row</th>
            """

    thead_flag = False
    for ads, value in today_data.items():
        # Get all keys
        all_keys = sorted(set(value.keys()))
        all_keys = [key for key in desired_order if key in all_keys] + [key for key in all_keys if
                                                                        key not in desired_order]

        # Add headers dynamically
        if not thead_flag:
            table += "".join(
                f"<th style='padding: 12px 15px; text-transform: uppercase; font-weight: bold; border-bottom: 1px solid #ddd;'>{key.replace('_', ' ').title()}</th>"
                for key in all_keys
            )
            table += "</tr></thead><tbody>"
            thead_flag = True

        # Add "Today" row
        table += "<tr style='background-color: #f9f9f9;'>"
        table += "<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; font-weight: bold; color: #333;'>Today</td>"
        # table += "".join(
        #     f"<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; color: #333;'>{round(value.get(key, 'N/A'), 2) if ['acos', 'Advertising performance'] in key.lower() and isinstance(value.get(key), (int, float)) else value.get(key, 'N/A')}</td>"
        #     for key in all_keys
        # )
        table += "".join(
            f"<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; color: #333;'>"
            f"{round(value.get(key, 'N/A'), 2) if any(word in key.lower() for word in ['acos', 'sales']) and isinstance(value.get(key), (int, float)) else value.get(key, 'N/A')}"
            f"</td>"
            for key in all_keys
        )
        table += "</tr>"

        # Add "Yesterday" row
        table += "<tr>"
        table += "<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; font-weight: bold; color: #333;'>Yesterday</td>"
        # table += "".join(
        #     f"<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; color: #333;'>{round(yesterday_data.get(ads, {}).get(key, 'N/A'), 2) if ['acos', 'advertising performance'] in key.lower() and isinstance(yesterday_data.get(ads, {}).get(key), (int, float)) else yesterday_data.get(ads, {}).get(key, 'N/A')}</td>"
        #     for key in all_keys
        # )
        # table += "".join(
        #     f"<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; color: #333;'>"
        #     f"{round(yesterday_data.get(ads, {}).get(key, 'N/A'), 2) if any(word in key.lower() for word in ['acos', 'advertising performance']) and isinstance(yesterday_data.get(ads, {}).get(key), (int, float)) else yesterday_data.get(ads, {}).get(key, 'N/A')}"
        #     f"</td>"
        #     for key in all_keys
        # )
        # table += "</tr>"

        table += "".join(
            f"<td style='padding: 12px 15px; border-bottom: 1px solid #ddd; color: #333;'>"
            f"{'{:.2f}'.format(yesterday_data.get(ads, {}).get(key, 'N/A')) if any(word in key.lower() for word in ['acos', 'sales']) and isinstance(yesterday_data.get(ads, {}).get(key), (int, float)) else yesterday_data.get(ads, {}).get(key, 'N/A')}"
            f"</td>"
            for key in all_keys
        )
        table += "</tr>"

        # Close the table
    table += """
        </tbody>
    </table>
    """

    return table


def mail_alert_ad_per(user_engine, mail_id):
    body_mail = ""
    to_json_list = {}
    ye_json_list = {}

    ad_list = ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS", "SPONSORED_DISPLAY"]
    for ad in ad_list:
        to_date = datetime.today().strftime('%Y-%m-%d')
        to_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Advertising performance reduced' AND history_date= '{to_date}' AND column_name LIKE '%{ad}%' """))
        to_alerts = to_sql_qu.fetchone()

        ye_date = datetime.today() - timedelta(days=1)
        ye_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Advertising performance reduced' AND history_date= '{ye_date.strftime('%Y-%m-%d')}' AND column_name LIKE '%{ad}%' """))
        ye_alerts = ye_sql_qu.fetchone()
        try:
            to_data = dict(to_alerts)
            ye_data = dict(ye_alerts)
            match_data = map_data(to_data.get('new_value'), ye_data.get('new_value'))
            if match_data:
                to_json_list[ad] = json.loads(to_data.get('json_data'))
                ye_json_list[ad] = json.loads(ye_data.get('json_data'))
        except:
            pass
    if to_json_list and ye_json_list:
        desired_order = [
            "row", "date", "advertising_type", "current_start_date",
            "current_end_date", "current_sales", "previous_start_date",
            "previous_end_date", "previous_sales"
        ]
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Advertising Performance Comparison Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                       <html>
                       <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                           <p></p>
                           <h3>Advertising Performance Comparison</h3>
                           {table}
                       </body>
                       </html>
                       """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Advertising Performance Comparison Alert")


def mail_alert_acos(user_engine, mail_id):
    body_mail = ""
    to_json_list = {}
    ye_json_list = {}

    ad_list = ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS", "SPONSORED_DISPLAY"]
    for ad in ad_list:
        to_date = datetime.today().strftime('%Y-%m-%d')
        to_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Acos increasing by higher margin' AND history_date= '{to_date}' AND column_name LIKE '%{ad}%' """))
        to_alerts = to_sql_qu.fetchone()

        ye_date = datetime.today() - timedelta(days=1)
        ye_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Acos increasing by higher margin' AND history_date= '{ye_date.strftime('%Y-%m-%d')}' AND column_name LIKE '%{ad}%' """))
        ye_alerts = ye_sql_qu.fetchone()

        keys_to_remove = ['previous_cost', 'previous_sales', 'current_cost', 'current_sales']
        try:
            to_data = pop_keys_from_json(dict(to_alerts), keys_to_remove)
            ye_data = pop_keys_from_json(dict(ye_alerts), keys_to_remove)

            match_data = map_data(to_data.get('new_value'), ye_data.get('new_value'))
            if match_data:
                to_json_list[ad] = json.loads(to_data.get('json_data'))
                ye_json_list[ad] = json.loads(ye_data.get('json_data'))
        except:
            pass
    if to_json_list and ye_json_list:
        desired_order = [
            "row", "date", "advertising_type", "current_start_date",
            "current_end_date", "current_acos", "previous_start_date",
            "previous_end_date", "previous_acos"
        ]
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Acos increasing by higher margin Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                           <html>
                           <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                               <p></p>
                               <h3>Acos increasing by higher margin</h3>
                               {table}
                           </body>
                           </html>
                           """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Acos increasing by higher margin Alert")


def mail_alert_ineligible_ads(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')
    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "Ineligible ads", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Ineligible ads", "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]

    except:
        today_data_list = []
        yesterday_data_list = []
        pass
    desired_order = ["row", "date", "eligibility_status", "asin", "sku"]
    map_data = map_other_data(today_data_list, yesterday_data_list)
    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"ineligible ads {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"ineligible ads {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Ineligible ads Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>Ineligible ads</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Ineligible ads Alert")


def mail_alert_campingns_getting_rejected(user_engine, mail_id):
    body_mail = ""
    to_json_list = {}
    ye_json_list = {}

    ad_list = ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS", "SPONSORED_DISPLAY"]
    for ad in ad_list:
        to_date = datetime.today().strftime('%Y-%m-%d')
        to_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Campaigns getting rejected' AND history_date= '{to_date}' AND column_name LIKE '%{ad}%' """))
        to_alerts = to_sql_qu.fetchone()

        ye_date = datetime.today() - timedelta(days=1)
        ye_sql_qu = user_engine.execute(
            text(
                f"""SELECT * FROM recommendation_alerts_history WHERE alert_type='Campaigns getting rejected' AND history_date= '{ye_date.strftime('%Y-%m-%d')}' AND column_name LIKE '%{ad}%' """))
        ye_alerts = ye_sql_qu.fetchone()
        try:
            to_data = dict(to_alerts)
            ye_data = dict(ye_alerts)

            match_data = map_data(to_data.get('new_value'), ye_data.get('new_value'))
            if match_data:
                to_json_list[ad] = json.loads(to_data.get('json_data'))
                ye_json_list[ad] = json.loads(ye_data.get('json_data'))
        except:
            pass
    if to_json_list and ye_json_list:
        desired_order = [
            "row", "date", "campaign_id", "campaign_name",
            "serving_status", "creation_date"
        ]
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Campaigns getting rejected Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                           <html>
                           <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                               <p></p>
                               <h3>Campaigns getting rejected</h3>
                               {table}
                           </body>
                           </html>
                           """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Campaigns getting rejected Alert")


def mail_alert_non_advertised(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')
    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "Non Advertised", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Non Advertised", "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []
        pass

    desired_order = ["row", "date", "eligibility_status", "asin", "sku"]
    map_data = map_other_data(today_data_list, yesterday_data_list)
    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"Non Advertised {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"Non Advertised {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Non Advertised Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>Non Advertised</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Non Advertised Alert")


def mail_alert_oos(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')
    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query, {"alert_type": "Out Of Stock", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Out Of Stock", "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []

    desired_order = ["row", "date", "eligibility_status", "asin", "sku"]
    map_data = map_other_data(today_data_list, yesterday_data_list)

    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"Out Of Stock {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"Out Of Stock {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Out Of Stock Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>Out Of Stock</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Out Of Stock Alert")


def mail_alert_sale_price(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')

    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "Sales price changes", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Sales price changes", "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []

    desired_order = ["row", "date", "eligibility_status", "asin", "sku"]
    map_data = map_other_data(today_data_list, yesterday_data_list)

    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"Sales price changes {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"Sales price changes {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Sales price changes Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>Sales price changes</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Sales price changes Alert")


def mail_seller_feedback(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')

    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "Negative seller feedback", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Negative seller feedback",
                                         "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []

    desired_order = ["row", "date", "FeedbackDate", "Rating", "Comments", "OrderId"]
    map_data = map_other_data(today_data_list, yesterday_data_list)

    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"Negative seller feedback {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"Negative seller feedback {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Negative seller feedback Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>Negative seller feedback</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Negative seller feedback Alert")


def mail_payment_issue(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')

    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "Payment/CC issue in advertised account",
                                         "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "Payment/CC issue in advertised account",
                                         "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []

    desired_order = ["row", "date", "billingStatusCode", "impact", "title", "suspensionDate", "notificationName"]
    map_data = map_other_data(today_data_list, yesterday_data_list)

    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"ineligible ads {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"ineligible ads {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"Payment/CC issue in advertised account Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                                   <html>
                                   <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                       <p></p>
                                       <h3>Payment/CC issue in advertised account</h3>
                                       {table}
                                   </body>
                                   </html>
                                   """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for Payment/CC issue in advertised account Alert")


def mail_buy_box_product(user_engine, mail_id):
    to_json_list = {}
    ye_json_list = {}

    today = datetime.today().strftime('%Y-%m-%d')
    yesterday = (datetime.today() - timedelta(days=1)).strftime('%Y-%m-%d')
    try:
        to_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        to_alerts = user_engine.execute(to_sql_query,
                                        {"alert_type": "BuyBox Affected Product", "history_date": today}).fetchall()
        today_data_list = [dict(alert) for alert in to_alerts]

        ye_sql_query = text(
            "SELECT * FROM recommendation_alerts_history WHERE alert_type = :alert_type AND history_date = :history_date")
        ye_alerts = user_engine.execute(ye_sql_query,
                                        {"alert_type": "BuyBox Affected Product", "history_date": yesterday}).fetchall()
        yesterday_data_list = [dict(alert) for alert in ye_alerts]
    except:
        today_data_list = []
        yesterday_data_list = []

    desired_order = ["row", "date", "buy_box_status", "asin", "sku", "buy_box_price"]
    map_data = map_other_data(today_data_list, yesterday_data_list)

    if map_data:
        for idx, aaaa in enumerate(map_data):
            to_json_list[f"BuyBox Affected Product {idx}"] = json.loads(aaaa.get('today_value'))
            ye_json_list[f"BuyBox Affected Product {idx}"] = json.loads(aaaa.get('yesterday_value'))
        table = generate_html_table(to_json_list, ye_json_list, desired_order=desired_order)
        subject = f"BuyBox Affected Product Alert {datetime.today().strftime('%Y-%m-%d')}"
        body = f"""
                               <html>
                               <body style="font-family: Arial, sans-serif; line-height: 1.6;">
                                   <p></p>
                                   <h3>BuyBox Affected Product</h3>
                                   {table}
                               </body>
                               </html>
                               """
        mail_code(subject, body, mail_id)
    else:
        print("Data same for BuyBox Affected Product Alert")


def main():
    logging.info("Process started")

    master_engine = connect_to_db()
    get_all_users = get_all_user(master_engine)
    master_engine.dispose()

    status = master_engine.pool.status()
    connections_in_pool = int(status.split("Connections in pool: ")[1].split()[0])
    if connections_in_pool != 0:
        master_engine.dispose()
    else:
        logging.info(f"master_engine connection in pool is : {connections_in_pool}")
        print(connections_in_pool)

    for g in get_all_users:
        db_name = dict(g.items()).get('db_name')
        print(db_name)
        name = dict(g.items()).get('name')
        if db_name == "esf_db_o4yyv1kxtm_aclivia_nutritions":

            # if db_name:
            user_engine = connect_to_db(username=None, password=None, host=None,
                                        port=None, db_name=db_name)
            try:
                mail_alert_ad_per(user_engine, dict(g.items()).get('email'))
                mail_alert_acos(user_engine, dict(g.items()).get('email'))
                mail_alert_ineligible_ads(user_engine, dict(g.items()).get('email'))
                mail_alert_campingns_getting_rejected(user_engine, dict(g.items()).get('email'))
                mail_alert_non_advertised(user_engine, dict(g.items()).get('email'))
                mail_alert_oos(user_engine, dict(g.items()).get('email'))
                mail_alert_sale_price(user_engine, dict(g.items()).get('email'))
                mail_seller_feedback(user_engine, dict(g.items()).get('email'))
                mail_payment_issue(user_engine, dict(g.items()).get('email'))
                mail_buy_box_product(user_engine, dict(g.items()).get('email'))
            except Exception as e:
                logging.error(f"Error in {name}: {e}")

            finally:
                user_engine.dispose()
                status = user_engine.pool.status()
                connections_in_pool = int(status.split("Connections in pool: ")[1].split()[0])
                if connections_in_pool != 0:
                    user_engine.dispose()
                else:
                    logging.info(f"user_engine connection in pool is : {connections_in_pool}")
                    print(connections_in_pool)

    logging.info("Process end")


if __name__ == '__main__':
    main()
