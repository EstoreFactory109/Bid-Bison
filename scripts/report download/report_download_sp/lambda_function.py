import ctypes as ct
import traceback
import xml.etree.ElementTree as ET
import csv
import boto3
from contextlib import suppress
from dateutil.parser import parse
from sp_api.api import *
from sqlalchemy import text

from helper import *


def lambda_handler(event, context):
    try:
        is_success, update_count, res, start_time = False, False, '', datetime.now()

        user_id = event.get('user_id')
        event_date = event.get('event_date')
        event_id = event.get('system_event_id')
        username = event.get('username')
        password = event.get('password')
        host = event.get('host')
        port = event.get('port')
        db_name = event.get('db_name')
        credentials_dict = event.get('credentials_dict')
        marketplace_id = event.get('marketplace_id')
        marketplace_name = event.get('marketplace_name')
        event_details = event.get('event_details')
        event_name = event.get('event_name')
        retry_count = event.get('retry_count')
        start_from_id = event.get('start_from_id')
        request_id = event.get('request_id')
        processing_start_time = event.get('processing_start_time')
        report_status = 'FAILED'

        print(user_id)
        print(event_id)
        print(start_from_id)
        print(request_id)

        user_engine = connect_to_db(username, password, host, port, db_name)

        if user_engine:
            document_id, report_id, report_name = event_details.get('report_document_id'), event_details.get(
                'report_id'), event_details.get('report_name')

            print(event_name)
            if document_id:
                print("report_document_id is present")
                res = get_sp_report_data(user_engine, credentials_dict, event_id, event_name, event_details,
                                         report_name, document_id, marketplace_id, marketplace_name, event_date,
                                         context, user_id, start_from_id=start_from_id)
            else:
                print("report_document_id is not present")
                document_id = get_sp_report_status(user_engine, credentials_dict, event_details, event_id,
                                                   event_name, report_id, marketplace_name, marketplace_id)

                if type(document_id) == str:
                    res = get_sp_report_data(user_engine, credentials_dict, event_id, event_name, event_details,
                                             report_name, document_id, marketplace_id, marketplace_name, event_date,
                                             context, user_id, start_from_id=start_from_id)
                elif type(document_id) == dict:
                    report_status = document_id['status']
                    update_count = True
                elif not document_id:
                    update_count = True

            if type(res) == int:
                _make_recursive_call(event, context, res, str(start_time))
                # user_engine.dispose()

                return False
            elif type(res) == list:
                _make_recursive_call(event, context, res[1], str(start_time), res[0])
                # user_engine.dispose()

                return False
            elif type(res) == dict:
                print('its dictionary')
                report_status = res['status']
                is_success = True
            # elif type(res) == bool:
            #     print('its bool')
            #     report_status = 'NO_DATA'
            #     is_success = True
            elif res:
                report_status = 'DONE'
                is_success = True

        else:
            print("Can not initialize user_engine")

        print(is_success)
        print(report_status)

        if is_success or (not is_success and (retry_count + 1 >= constants.RETRY_COUNT)):
            update_record_event_status(user_engine, report_status, event_id)

        end_time = datetime.now()
        if processing_start_time:
            try:
                start_time = datetime.strptime(processing_start_time, '%Y-%m-%d %H:%M:%S.%f')
            except ValueError:
                start_time = datetime.strptime(processing_start_time, '%Y-%m-%d %H:%M:%S')

        if event_details:
            event_details['processing_start_time'], event_details['processing_end_time'] = str(start_time), str(
                end_time)
        time_taken = (end_time - start_time).total_seconds()

        update_record_time_taken(user_engine, event_details, time_taken, event_id)
        if user_engine:
            # user_engine.dispose()
            pass

        print("event_id DONE :", event_id)

        return is_success
    except Exception as e:
        print("Exception occurred in lambda_handler function: ", e)
        with suppress(Exception):
            e_str = str(e).replace("'", "")
            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
            print(cmd)
            user_engine.execute(text(cmd))
            update_record_tries(user_engine, 'PENDING', event_id)
            log_errors(user_engine, event_id, event_name, str(e))
            # user_engine.dispose()
        return False
    finally:
        try:
            if not user_engine.closed:
                try:
                    # try:
                    #     status = master_engine.pool.status()
                    #     connections_in_pool = int(status.split("Connections in pool: ")[1].split()[0])
                    # except Exception as e:
                    #     status = ''
                    #     connections_in_pool = 0
                    try:
                        user_status = user_engine.pool.status()
                        user_connections_in_pool = int(user_status.split("Connections in pool: ")[1].split()[0])
                    except Exception as e:
                        user_status = ''
                        user_connections_in_pool = 0

                    if user_connections_in_pool != 0:
                        user_engine.dispose()
                    else:
                        print(f"User Engine connection pool :{user_connections_in_pool}")
                except Exception as e:
                    print(e)
            else:
                print(f"User Engine and User Engine connection close...")
        except Exception as e:
            print("Error in finally", e)


def _make_recursive_call(event, context, processed_id, start_time, request_id=None):
    """
        This function, calls the same lambda function to continue the execution if the Lambda had been cut off in 15
        minutes

        Args:
            event (obj): event parameter of the lambda_handler() function
            context (): context parameter of the lambda_handler() function
            processed_id (): ID to continue the execution from
            start_time (): start time of the data sync
            request_id (): option. Required only for transaction reports

        Returns:
            Nothing
    """
    # ── Depth guard ───────────────────────────────────────────────────────────
    # Each re-invocation increments recursion_depth.  If the counter reaches
    # MAX_RECURSION_DEPTH we abort instead of chaining another Lambda.  This
    # prevents runaway chains caused by progress not advancing (e.g. the report
    # is unexpectedly large, a row index is stuck, or an upstream bug keeps
    # returning the same start_from_id).
    MAX_RECURSION_DEPTH = 50

    current_depth = int(event.get('recursion_depth', 0))
    if current_depth >= MAX_RECURSION_DEPTH:
        event_id = event.get('system_event_id', 'unknown')
        print(
            f"[_make_recursive_call] ABORT: recursion_depth={current_depth} reached limit "
            f"MAX_RECURSION_DEPTH={MAX_RECURSION_DEPTH} for event_id={event_id}. "
            "Stopping chain to prevent runaway invocations."
        )
        return

    event['recursion_depth'] = current_depth + 1
    # ─────────────────────────────────────────────────────────────────────────

    print(f"new function invoked (recursion_depth={current_depth + 1})")

    event['processing_start_time'] = start_time
    event['start_from_id'] = processed_id

    if request_id is not None:
        event['request_id'] = request_id

    lambda_client = boto3.client('lambda')
    lambda_client.invoke(FunctionName=context.function_name,
                         InvocationType='Event',
                         Payload=json.dumps(event))
    return


def prepare_event_details(data, event_details):
    if data.get('reportId'):
        event_details['report_id'] = data.get('reportId')

    event_details['report_document_id'] = data.get('reportDocumentId')
    event_details['processing_status'] = data.get('processingStatus')
    event_details['created_time'] = data.get('createdTime')
    event_details['data_start_time'] = data.get('dataStartTime')
    event_details['data_end_time'] = data.get('dataEndTime')
    event_details['processing_start_time'] = data.get('processingStartTime')
    event_details['processing_end_time'] = data.get('processingEndTime')
    return event_details


def get_report_list(user_engine, credentials_dict, event_details, marketplace_name, marketplace_id, event_id,
                    event_name):
    res = Reports(credentials=credentials_dict,
                  marketplace=get_marketplace(marketplace_name.lower())).get_reports(
        reportTypes=[event_details['report_name'].upper()],
        processingStatuses=['DONE'],
        marketplaceIds=[marketplace_id])

    if res and res.payload and res.payload.get('reports'):
        data = res.payload.get('reports')[0]
        event_details = prepare_event_details(data, event_details)
        update_record_event_details(user_engine, event_details, 1, event_id)
        is_success = data.get('reportDocumentId')
    elif res and res.errors:
        update_record_tries(user_engine, 'PENDING', event_id)
        log_errors(user_engine, event_id, event_name, res.errors)
        is_success = False
    else:
        update_record_tries(user_engine, 'PENDING', event_id)
        is_success = False

    return is_success


def get_sp_report_status(user_engine, credentials_dict, event_details, event_id, event_name, report_id,
                         marketplace_name, marketplace_id):
    """
        This function checks for the report status and returns the document id if the status is done

        Args:
            user_engine (obj): SQLAlchemy object for the user database
            credentials_dict (dict): SP credentials dictionary of the user
            event_details (dict): data from event_details column from DB
            event_id (int): ID of the event in DB
            event_name (str): name of the event
            report_id (str): report ID to check the status for
            marketplace_name (str): name of the marketplace of a user
            marketplace_id (str): id of the marketplace of a user

        Returns:
            document ID if status is SUCCESS. False otherwise
    """
    try:
        print("get_sp_report_status function gets called")

        is_success = False

        # if event_details.get('report_name', '').upper() == 'GET_FBA_MYI_ALL_INVENTORY_DATA':
        #     is_success = get_report_list(user_engine, credentials_dict, event_details, marketplace_name,
        #                                  marketplace_id, event_id, event_name)
        # else:
        res = Reports(credentials=credentials_dict,
                      marketplace=get_marketplace(marketplace_name.lower())).get_report(report_id)
        data = res.payload

        print("report proessing status---------: ", data.get('processingStatus'))

        if data and data.get('processingStatus') in ('FATAL', 'CANCELLED'):
            print("status is fatal or cancelled")
            is_success = get_report_list(user_engine, credentials_dict, event_details, marketplace_name,
                                         marketplace_id, event_id, event_name)
        elif data and data.get('reportDocumentId'):
            print("reportDocumentId: %s", data.get('reportDocumentId'))
            event_details = prepare_event_details(data, event_details)

            update_record_event_details(user_engine, event_details, 1, event_id)
            is_success = data.get('reportDocumentId')
        elif data and data.get('processingStatus') in ('IN_PROGRESS', 'IN_QUEUE'):
            print("status is in progress or in queue")
            user_engine.execute(
                text(
                    f"UPDATE system_event_processes SET note = 'Getting status {data.get('processingStatus')} from Amazon', updated_at = {datetime.now().timestamp()} WHERE id = {event_id}"
                    )
                )
            update_record_event_status(user_engine, 'PENDING', event_id)
            is_success = True

        return is_success
    except Exception as e:
        print("Exception occurred in get_sp_report_status function: %s", e)
        update_record_tries(user_engine, 'PENDING', event_id)
        log_errors(user_engine, event_id, event_name, str(e))
        return False


def convert_to_dict(records_list):
    """
        This function converts the list of str to dict

        Args:
            records_list (list): list of records to convert to dictionary

        Returns:
            dictionary of the records
    """
    try:
        print("convertToDict function gets called")
        master = []
        for index in range(1, len(records_list)):
            row = records_list[index]
            if row and row[0]:
                temp = {}
                for column_name, column_value in zip(records_list[0], row):
                    column_name = column_name.lower().replace(" ", "_").replace("\r", "").replace("-", "_").replace(
                        "?", "").replace("(", "").replace(")", "").replace('"', '').replace(".", "").replace("/", "_")
                    temp[column_name] = column_value.replace("\r", "").replace("'", "")
                    # column_name = remove_special_chars(column_name.lower()).replace(" ", "_").replace("-", "_")
                    # temp[column_name] = remove_special_chars(column_value)
                master.append(temp)

        return master
    except Exception as e:
        print("Exception occurred in convertToDict function: %s", e)
        return []


def parse_xml(decrypted_report):
    """
        This function parses the XML response and returns the dict

        Args:
            decrypted_report (str): decrypted report in XML format

        Returns:
            list of decrypted report
    """
    try:
        main_list = []
        root = ET.fromstring(decrypted_report)
        entry_root = root.findall('Message')
        if entry_root is not None:
            for child in entry_root:
                main_dict = {}
                content_node = child.find('Order')
                if content_node:
                    for content in content_node:
                        check_children(content, main_dict)
                    main_list.append({k: ('' if v is None else v) for k, v in main_dict.items()})
        return main_list
    except Exception as e:
        print("Exception occurred in parse_xml function: %s", e)
        return []


def check_children(content, main_dict):
    """
        This function checks for the childs of the XML node and if present, gets the data from it

        Args:
            content (str): node of XML
            main_dict (dict): dictionary to append the value of the node to

        Returns:
            dicrionary with the key: value of node and its respective values
    """
    try:
        if list(content):
            for child in list(content):
                check_children(child, main_dict)
        else:
            main_dict[content.tag] = content.text
        return main_dict
    except Exception as e:
        print("Exception occurred in check_children function: %s", e)
        return {}


def create_product_title_dict(user_engine):
    try:
        asin_title_list = user_engine.execute("""SELECT asin1, item_name FROM product_report_data WHERE asin1 is not 
        NULL GROUP BY asin1""").fetchall()

        if asin_title_list:
            return defaultdict(str, dict(asin_title_list))
        return defaultdict(str, [])
    except Exception as e:
        logging.info("inside create_product_title_dict function")
        return defaultdict(str, [])


def create_skus_dict(user_engine):
    try:
        asin_list = user_engine.execute("""SELECT asin1, seller_sku FROM product_report_data WHERE asin1 is not NULL 
        GROUP BY asin1""").fetchall()

        if asin_list:
            return defaultdict(str, dict(asin_list))
        return defaultdict(str, [])
    except Exception as e:
        logging.info("inside create_skus_dict function")
        return defaultdict(str, [])


def create_vat_dict(engine: Session, marketplace_id: str) -> defaultdict:
    """
        This function creates the VAT dictionary, required to sync cog in returns table

        Args:
            engine: SQLAlchemy object of user
            marketplace_id: marketplace id of the seller

        Returns:
            brands dictionary in the following format
            {'sku_here': brand_id_here}
    """
    try:
        vat = engine.execute(f"""SELECT sku, total_vat FROM sku_data WHERE marketplace_id='{marketplace_id}' GROUP 
        BY sku""").fetchall()
        if vat:
            return defaultdict(str, dict(vat))
        return defaultdict(str, [])
    except Exception as e:
        print("Exception happened in create_cogs_dict function: ", e)
        return defaultdict(str, [])


def get_sp_report_data(user_engine, credentials_dict, event_id, event_name, event_details, report_name, document_id,
                       marketplace_id, marketplace_name, event_date, context, user_id, start_from_id=None,
                       is_csv=False):
    """
        This function downloads the report based on the document id and report name given

        Args:
            user_engine (obj): SQLAlchemy object of the user database
            credentials_dict (dict): dictionary of the user's SP credentials
            event_id (int): ID of the event log in in database
            event_name (str): name of the event
            report_name (str): name of the report to download the data for
            document_id (str): document ID, received from the get_sp_report_status() function
            marketplace_id (str): marketplace ID of the user
            marketplace_name (str): marketplace name of the user
            event_date (str): date of the event
            context (obj): lambda object
            start_from_id (int): optional. Required to continue the execution where the lambda had stopped from.
                            Lambda cuts off in 15 minutes
            is_csv (bool): optional

        Returns:
            True, if the report sync was successful. False otherwise
    """
    try:
        print("get_sp_report_data function gets called")
        values, inserted_data, query_success, is_success, timeout_mili_seconds, index_start, update_sku_data, \
            sku_data_dict = '', False, False, False, 80000, 1, False, {}
        no_data = True

        csv.field_size_limit(int(ct.c_ulong(-1).value // 2))

        print("get_marketplace(marketplace_name.lower())", get_marketplace(marketplace_name.lower()))

        download_report_data = Reports(
            credentials=credentials_dict,
            marketplace=get_marketplace(marketplace_name.lower())
        )

        download_report_data = download_report_data.get_report_document(document_id, download=True).payload

        print(download_report_data)

        if download_report_data.get('document'):
            if report_name.lower() not in ("get_brand_analytics_search_terms_report", 'get_sales_and_traffic_report'):
                # data = download_report_data.get('document')

                report_reader = csv.DictReader(download_report_data.get('document').splitlines(), delimiter='\t')
                print("report_reader", report_reader)

                if start_from_id is not None:
                    print('start_from_id is not none')
                    data = report_reader[start_from_id:]
                    index_start = start_from_id + 1
                else:
                    data = report_reader
            else:
                data = download_report_data.get('document')

            print("Report type is: ", report_name)
            # brands_dict = create_brands_dict(user_engine, marketplace_id)
            # cogs_dict = create_cogs_dict(user_engine, marketplace_id)
            # # vat_dict = create_vat_dict(user_engine, marketplace_id)

            if report_name.lower() == 'get_sales_and_traffic_report':
                # breakpoint()
                # print('it is get_sales_and_traffic_report report', data)
                print("============", data)
                data = json.loads(data)
                report_date = ''
                table_name = 'get_sales_and_traffic_report'
                report_specification = data.get('reportSpecification')
                sales_and_traffic_by_asin = data.get('salesAndTrafficByAsin')

                if report_specification:
                    report_date = report_specification['dataEndTime']

                if report_date:
                    if sales_and_traffic_by_asin:
                        print("Start DELETE Duplicate")
                        user_engine.execute(text(f"""
                                            DELETE FROM {table_name}
                                            WHERE sales_date=:date
                                        """), {'date': report_date})
                        print("End DELETE Duplicate")

                    print("table_name", table_name)

                    sql = f"""
                            INSERT INTO {table_name} (system_event_process_id, sku, sales_date, parent_asin, child_asin, brand_id,
                                        sessions, session_percentage, page_views, page_view_percentage,
                                        buy_box_percentage, units_ordered, units_ordered_b2b,
                                        unit_session_percentage, unit_session_percentage_b2b, ordered_product_sales,
                                        ordered_product_sales_b2b, total_order_items, total_order_items_b2b,
                                        browser_sessions, mobile_app_sessions, browser_session_percentage,
                                        mobile_app_session_percentage, browser_page_views, mobile_app_page_views,
                                        browser_page_views_percentage, mobile_app_page_views_percentage,
                                        marketplace_id, created_at, updated_at)
                            VALUES
                        """

                    if sales_and_traffic_by_asin:
                        print("starting extracting data")
                        for index, column in enumerate(sales_and_traffic_by_asin, index_start):
                            sales_by_asin = column.get('salesByAsin', {})
                            traffic_by_asin = column.get('trafficByAsin', {})
                            res = defaultdict(str, column)
                            sale_by_asin_res = defaultdict(str, sales_by_asin)
                            traffic_by_asin_res = defaultdict(str, traffic_by_asin)
                            product_sales = product_sales_b2b = 0
                            if sale_by_asin_res['orderedProductSales']:
                                product_sales = sale_by_asin_res['orderedProductSales']['amount']

                            if sale_by_asin_res['orderedProductSalesB2B']:
                                product_sales_b2b = sale_by_asin_res['orderedProductSalesB2B']['amount']

                            # brand_id = find_brand_id(res['childAsin'], res['sku'], asin_brands_dict, sku_brands_dict)
                            brand_id = ''
                            values += f"""
                                        ({event_id},
                                        '{res.get('sku')}',
                                        '{report_date}',
                                        '{res['parentAsin']}',
                                        '{res['childAsin']}',
                                        '{brand_id}',
                                        '{traffic_by_asin_res['sessions']}',
                                        '{traffic_by_asin_res['sessionPercentage']}',
                                        '{traffic_by_asin_res['pageViews']}',
                                        '{traffic_by_asin_res['pageViewsPercentage']}',
                                        '{traffic_by_asin_res['buyBoxPercentage']}',
                                        '{sale_by_asin_res['unitsOrdered']}',
                                        '{sale_by_asin_res['unitsOrderedB2B']}',
                                        '{traffic_by_asin_res['unitSessionPercentage']}',
                                        '{traffic_by_asin_res['unitSessionPercentageB2B']}',
                                        '{product_sales}',
                                        '{product_sales_b2b}',
                                        '{sale_by_asin_res['totalOrderItems']}',
                                        '{sale_by_asin_res['totalOrderItemsB2B']}',
                                        '{traffic_by_asin_res['browserSessions']}',
                                        '{traffic_by_asin_res['mobileAppSessions']}',
                                        '{traffic_by_asin_res['browserSessionPercentage']}',
                                        '{traffic_by_asin_res['mobileAppSessionPercentage']}',
                                        '{traffic_by_asin_res['browserPageViews']}',
                                        '{traffic_by_asin_res['mobileAppPageViews']}',
                                        '{traffic_by_asin_res['browserPageViewsPercentage']}',
                                        '{traffic_by_asin_res['mobileAppPageViewsPercentage']}',
                                        '{marketplace_id}',
                                        '{datetime.now().timestamp()}',
                                        '{datetime.now().timestamp()}')
                                            """
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                            print("===========", values)

                    else:
                        res = {'status': 'NO_DATA'}
                        return res
                        # if index % CHUNK_SIZE == 0:
                        #     print("inside executing with chunk")
                        #     try:
                        #         print("Executing %s chunk SQL to insert data in tables", CHUNK_SIZE)
                        #         user_engine.execute(text(sql + values))
                        #         values, query_success, start_from_id = '', True, index
                        #     except Exception as e:
                        #         traceback.print_exc()
                        #         print(e)
                        #         log_errors(user_engine, event_id, event_name, str(e))
                        #         query_success = False
                        #         break
                        # else:
                        #     query_success = True
                        #     values += ','

                # if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                #     print("less than 60 seconds")
                #     return start_from_id
                # else:
                #     query_success = True

            if report_name.lower() == 'get_merchant_listings_all_data':
                no_data = True
                for index, row in enumerate(data, index_start):
                    res = defaultdict(str, row)
                    no_data = False

                    if marketplace_id == 'A13V1IB3VIYZZH':
                        # For French marketplace
                        asin = res['product-id']
                    else:
                        asin = res['asin1']

                    existing_data = user_engine.execute(f"""SELECT count(id) FROM product_report_data WHERE 
                    asin1='{asin}' AND seller_sku='{res['seller-sku']}' AND marketplace_id='{marketplace_id}' 
                    """).fetchone()

                    if existing_data and existing_data[0]:
                        sql = f"""UPDATE product_report_data SET
                                    system_event_process_id='{event_id}',
                                    marketplace_id='{marketplace_id}',
                                    marketplace='{marketplace_name}',
                                    item_name='{remove_special_chars(res['item-name'])}',
                                    item_description='{remove_special_chars(res['item-description'])}',
                                    status='{res['status']}',
                                    listing_id='{res['listing-id']}',
                                    seller_sku='{res['seller-sku']}',
                                    price='{res['price']}',
                                    quantity='{res['quantity']}',
                                    open_date='{res['open-date']}',
                                    item_is_marketplace='{res['item-is-marketplace']}',
                                    product_id_type='{res['product-id-type']}',
                                    zshop_shipping_fee='{res['zshop-shipping-fee']}',
                                    item_note='{res['item-note']}',
                                    item_condition='{res['item-condition']}',
                                    zshop_category1='{res['zshop-category1']}',
                                    zshop_browse_path='{res['zshop-browse-path']}',
                                    zshop_storefront_feature='{res['zshop-storefront-feature']}',
                                    asin1='{asin}',
                                    asin2='{res['asin2']}',
                                    asin3='{res['asin3']}',
                                    will_ship_internationally='{res['will-ship-internationally']}',
                                    expedited_shipping='{res['expedited-shipping']}',
                                    zshop_boldface='{res['zshop-boldface']}',
                                    product_id='{res['product-id']}',
                                    bid_for_featured_placement='{res['bid-for-featured-placement']}',
                                    add_delete='{res['add-delete']}',
                                    pending_quantity='{res['pending-quantity']}',
                                    fulfillment_channel='{res['fulfillment-channel']}',
                                    merchant_shipping_group='{res['merchant-shipping-group']}',
                                    updated_at='{datetime.now().timestamp()}'
                                WHERE asin1='{asin}' AND 
                                      seller_sku='{res['seller-sku']}' AND
                                      marketplace_id='{marketplace_id}'"""
                    else:
                        sql = f"""INSERT INTO product_report_data (system_event_process_id, 
                        marketplace_id, marketplace, item_name, item_description, status, listing_id, seller_sku, 
                        price, quantity, sales_rank, open_date, image_url, item_is_marketplace, 
                        product_id_type, zshop_shipping_fee, item_note, item_condition, zshop_category1, 
                        zshop_browse_path, zshop_storefront_feature, asin1, asin2, asin3, 
                        will_ship_internationally, expedited_shipping, zshop_boldface, product_id, 
                        bid_for_featured_placement, add_delete, pending_quantity, fulfillment_channel, 
                        merchant_shipping_group, source, created_at, updated_at) VALUES 
                                ('{event_id}',
                                 '{marketplace_id}',
                                 '{marketplace_name}',
                                 '{remove_special_chars(res['item-name'])}',
                                 '{remove_special_chars(res['item-description'])}',
                                 '{res['status']}',
                                 '{res['listing-id']}',
                                 '{res['seller-sku']}',
                                 '{res['price']}',
                                 '{res['quantity']}',
                                 '{res['sales-rank']}',
                                 '{res['open_date']}',
                                 '{res['image-url']}',
                                 '{res['item-is-marketplace']}',
                                 '{res['product-id-type']}',
                                 '{res['zshop-shipping-fee']}',
                                 '{res['item-note']}',
                                 '{res['item-condition']}',
                                 '{res['zshop-category1']}',
                                 '{res['zshop-browse_path']}',
                                 '{res['zshop-storefront-feature']}',
                                 '{asin}',
                                 '{res['asin2']}',
                                 '{res['asin3']}',
                                 '{res['will-ship-internationally']}',
                                 '{res['expedited-shipping']}',
                                 '{res['zshop-boldface']}',
                                 '{res['product-id']}',
                                 '{res['bid-for-featured-placement']}',
                                 '{res['add-delete']}',
                                 '{res['pending-quantity']}',
                                 '{res['fulfillment-channel']}',
                                 '{res['merchant-shipping-group']}',
                                 'Amazon',
                                 '{datetime.now().timestamp()}',
                                 '{datetime.now().timestamp()}')"""

                    try:
                        user_engine.execute(text(sql))
                        query_success = True
                    except Exception as e:
                        query_success = False
                        log_errors(user_engine, event_id, event_name, str(e))
                        break

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return index

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_flat_file_all_orders_data_by_order_date_general":
                no_data = True
                for index, row in enumerate(data, index_start):
                    res = defaultdict(str, row)
                    no_data = False
                    print("red data ----- : ", res)

                    existing_data = user_engine.execute(f"""SELECT id FROM order_report_data WHERE amazon_order_id=
                    '{res['amazon-order-id']}' AND sku='{res['sku']}' AND marketplace_id='{marketplace_id}'""").fetchone()

                    if existing_data and existing_data[0]:
                        print("---UPDATE---")
                        # continue
                        sql = f"""UPDATE order_report_data SET 
                                    system_event_process_id='{event_id}',
                                    brand_id='0',
                                    amazon_order_id='{res['amazon-order-id']}',
                                    merchant_order_id='{res['merchant-order-id']}',
                                    purchase_date='{res['purchase-date']}',
                                    purchase_date_utc='{res['purchase-date']}',
                                    last_updated_date='{res['last-updated-date']}',
                                    order_status='{res['order-status']}',
                                    item_status='{res['item-status']}',
                                    fulfillment_channel='{res['fulfillment-channel']}',
                                    sales_channel='{res['sales-channel']}',
                                    order_channel='{res['order-channel']}',
                                    url='{res['url']}',
                                    ship_service_level='{res['ship-service-level']}',
                                    product_name='{remove_special_chars(res['product-name'])}',
                                    sku='{res['sku']}',
                                    asin='{res['asin']}',
                                    quantity='{res['quantity']}',
                                    currency='{res['currency']}',
                                    item_price='{res['item-price']}',
                                    item_tax='{res['item-tax']}',
                                    shipping_price='{res['shipping-price']}',
                                    shipping_tax='{res['shipping-tax']}',
                                    gift_wrap_price='{res['gift-wrap-price']}',
                                    gift_wrap_tax='{res['gift-wrap-tax']}',
                                    item_promotion_discount='{res['item-promotion-discount']}',
                                    ship_promotion_discount='{res['ship-promotion-discount']}',
                                    ship_city='{remove_special_chars(res['ship-city'])}',
                                    ship_state='{remove_special_chars(res['ship-state'])}',
                                    ship_postal_code='{res['ship-postal-code']}',
                                    ship_country='{remove_special_chars(res['ship-country'])}',
                                    promotion_ids='{remove_special_chars(res['promotion-ids'])}',
                                    is_business_order='{res['is-business-order']}',
                                    purchase_order_number='{res['purchase_order-number']}',
                                    price_designation='{res['price-designation']}',
                                    marketplace_id='{marketplace_id}',
                                    marketplace='{marketplace_name}',
                                    updated_at='{datetime.now().timestamp()}',
                                    status=0
                                    WHERE amazon_order_id='{res['amazon-order-id']}' 
                                          AND sku='{res['sku']}' 
                                          AND marketplace_id='{marketplace_id}'"""
                    else:
                        print("---INSERT---")

                        sql = f"""INSERT INTO order_report_data (system_event_process_id, brand_id, 
                        amazon_order_id, merchant_order_id, purchase_date, purchase_date_utc, last_updated_date, 
                        order_status, item_status, fulfillment_channel, sales_channel, order_channel, url, 
                        ship_service_level, product_name, sku, asin, quantity, currency, item_price, 
                        item_tax, shipping_price, shipping_tax, gift_wrap_price, gift_wrap_tax, 
                        item_promotion_discount, ship_promotion_discount, ship_city, ship_state, 
                        ship_postal_code, ship_country, promotion_ids, is_business_order, purchase_order_number, 
                        price_designation, marketplace_id, marketplace, created_at, updated_at, 
                        status) VALUES 
                                      ('{event_id}',
                                       '0',
                                       '{res['amazon-order-id']}',
                                       '{res['merchant-order-id']}',
                                       '{res['purchase-date']}',
                                       '{res['purchase-date']}',
                                       '{res['last-updated-date']}',
                                       '{res['order-status']}',
                                       '{res['item-status']}',
                                       '{res['fulfillment-channel']}',
                                       '{res['sales-channel']}',
                                       '{res['order-channel']}',
                                       '{res['url']}',
                                       '{res['ship-service-level']}',
                                       '{remove_special_chars(res['product-name'])}',
                                       '{res['sku']}',
                                       '{res['asin']}',
                                       '{res['quantity']}',
                                       '{res['currency']}',
                                       '{res['item-price']}',
                                       '{res['item-tax']}',
                                       '{res['shipping-price']}',
                                       '{res['shipping-tax']}',
                                       '{res['gift-wrap-price']}',
                                       '{res['gift-wrap-tax']}',
                                       '{res['item-promotion-discount']}',
                                       '{res['ship-promotion-discount']}',
                                       '{remove_special_chars(res['ship-city'])}',
                                       '{remove_special_chars(res['ship-state'])}',
                                       '{res['ship-postal-code']}',
                                       '{remove_special_chars(res['ship-country'])}',
                                       '{remove_special_chars(res['promotion-ids'])}',
                                       '{res['is-business-order']}',
                                       '{res['purchase-order-number']}',
                                       '{res['price-designation']}',
                                       '{marketplace_id}',
                                       '{marketplace_name}',
                                       '{datetime.now().timestamp()}',
                                       '{datetime.now().timestamp()}',
                                       0)"""

                    try:
                        sku_data_dict.update({res['sku']: float(res['item-price']) / int(res['quantity'])})
                    except:
                        sku_data_dict.update({res['sku']: 0})

                    try:
                        print("data INSERTED")
                        user_engine.execute(text(sql))
                        query_success = True
                    except Exception as e:
                        print('error')
                        query_success = False
                        log_errors(user_engine, event_id, event_name, str(e))
                        break

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return index

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_reserved_inventory_data":
                print("Inside GET_RESERVED_INVENTORY_DATA ")
                sql = """INSERT INTO reserved_inventory (system_event_process_id, brand_id, ri_date, sku, fnsku, 
                asin, product_name, reserved_qty, reserved_customerorders, reserved_fc_transfers, 
                reserved_fc_processing, marketplace_id, marketplace, created_at, updated_at, status) VALUES """

                user_engine.execute(f"""DELETE FROM reserved_inventory WHERE ri_date='{event_date}' AND 
                marketplace_id='{marketplace_id}' """)

                no_data = True
                for index, row in enumerate(data, index_start):
                    res = defaultdict(str, row)
                    no_data = False
                    print("data length : ", res)
                    values += f"""('{event_id}',
                                   '0',
                                   '{datetime.now().date()}',
                                   '{res['sku']}',
                                   '{res['fnsku']}',
                                   '{res['asin']}',
                                   '{remove_special_chars(res['product-name'])}',
                                   '{res['reserved_qty']}',
                                   '{res['reserved_customerorders']}',
                                   '{res['reserved_fc-transfers']}',
                                   '{res['reserved_fc-processing']}',
                                   '{marketplace_id}',
                                   '{marketplace_name}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}',
                                   0)"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print("Executing %s chunk SQL to insert data in tables", constants.CHUNK_SIZE)
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            print(e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return index

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_fba_fulfillment_customer_returns_data":
                master_dict = {}
                no_data = True
                for index, row in enumerate(data, index_start):
                    res = defaultdict(str, row)
                    no_data = False

                    temp = {}
                    try:
                        temp[res['order-id']][res['sku']]['quantity'] += int(res['quantity'])
                        temp[res['order-id']][res['sku']]['license-plate-number'] += ', ' + \
                                                                                     str(res['license-plate-number'])
                        print('present')
                    except Exception as e:
                        temp[res['order-id']] = {res['sku']: row}
                    master_dict.update(temp)

                    with suppress(Exception):
                        sku_data = master_dict[res['order-id']][res['sku']]
                        sku_data = defaultdict(str, sku_data)

                        existing_data = user_engine.execute(f"""SELECT count(id) FROM return_report_data WHERE 
                        return_date='{sku_data['return-date']}' AND sku='{sku_data['sku']}' AND order_id=
                        '{sku_data['order-id']}' AND marketplace_id='{marketplace_id}' """).fetchone()

                        if existing_data and existing_data[0]:
                            sql = f"""UPDATE return_report_data SET 
                                        system_event_process_id='{event_id}',
                                        brand_id='0',
                                        marketplace_id='{marketplace_id}',
                                        marketplace='{marketplace_name}',
                                        return_date='{sku_data['return-date']}',
                                        return_date_utc='{sku_data['return-date']}',
                                        order_id='{sku_data['order-id']}',
                                        sku='{sku_data['sku']}',
                                        asin='{sku_data['asin']}',
                                        fnsku='{sku_data['fnsku']}',
                                        refunded_amount='{sku_data['refunded-amount']}',
                                        refunded_tax_amount='{sku_data['refunded-tax-amount']}',
                                        refunded_fba_fees='{sku_data['refunded-fba-fees']}',
                                        refunded_comission_fees='{sku_data['refunded-comission-fees']}',
                                        product_name='{remove_special_chars(sku_data['product-name'])}',
                                        quantity='{sku_data['quantity']}',
                                        fulfillment_center_id='{sku_data['fulfillment-center-id']}',
                                        detailed_disposition='{sku_data['detailed-disposition']}',
                                        reason='{sku_data['reason']}',
                                        status='{sku_data['status']}',
                                        license_plate_number='{sku_data['license-plate-number']}',
                                        customer_comments='{remove_special_chars(sku_data['customer-comments'])}',
                                        return_formated_date='
                                        {datetime.strptime(sku_data['return-date'], '%Y-%m-%dT%H:%M:%S%z')}',
                                        is_refund_updated=0,
                                        updated_at={datetime.now().timestamp()}
                                      WHERE return_date='{sku_data['return-date']}' AND 
                                            sku='{sku_data['sku']}' AND 
                                            order_id='{sku_data['order-id']}' AND 
                                            marketplace_id='{marketplace_id}' """
                        else:
                            sql = f"""INSERT INTO return_report_data (system_event_process_id, brand_id, 
                            marketplace_id, marketplace, return_date, return_date_utc, order_id, sku, asin, 
                            fnsku, refunded_amount, refunded_tax_amount, refunded_fba_fees, 
                            refunded_comission_fees, product_name, quantity, fulfillment_center_id, 
                            detailed_disposition, reason, status, license_plate_number, customer_comments, 
                            return_formated_date, is_refund_updated, created_at, updated_at) VALUES 
                                        ('{event_id}',
                                         '0',
                                         '{marketplace_id}',
                                         '{marketplace_name}',
                                         '{sku_data['return-date']}',
                                         '{sku_data['return-date']}',
                                         '{sku_data['order-id']}',
                                         '{sku_data['sku']}',
                                         '{sku_data['asin']}',
                                         '{sku_data['fnsku']}',
                                         '{sku_data['refunded-amount']}',
                                         '{sku_data['refunded-tax_amount']}',
                                         '{sku_data['refunded-fba_fees']}',
                                         '{sku_data['refunded-comission_fees']}',
                                         '{remove_special_chars(sku_data['product-name'])}',
                                         '{sku_data['quantity']}',
                                         '{sku_data['fulfillment-center-id']}',
                                         '{sku_data['detailed-disposition']}',
                                         '{sku_data['reason']}',
                                         '{sku_data['status']}',
                                         '{sku_data['license-plate-number']}',
                                         '{remove_special_chars(sku_data['customer-comments'])}',
                                         '{datetime.strptime(sku_data['return-date'], '%Y-%m-%dT%H:%M:%S%z')}',
                                         0,
                                         '{datetime.now().timestamp()}',
                                         '{datetime.now().timestamp()}') """

                        try:
                            user_engine.execute(text(sql))
                            query_success = True
                        except Exception as e:
                            print(e)
                            query_success = False
                            log_errors(user_engine, event_id, event_name, str(e))
                            break

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return index

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_fba_myi_all_inventory_data":

                print("INSIDE GET_FBA_MYI_ALL_INVENTORY_DATA ", report_name)

                sql = """INSERT INTO archived_inventory (system_event_process_id,brand_id, ai_date, marketplace_id, 
                marketplace, sku, fnsku, asin, product_name, condition_type, your_price, mfn_listing_exists, 
                afn_listing_exists, mfn_fulfillable_quantity, afn_warehouse_quantity, afn_fulfillable_quantity, 
                afn_unsellable_quantity, afn_reserved_quantity, afn_total_quantity, per_unit_volume, 
                afn_inbound_working_quantity, afn_inbound_shipped_quantity, afn_inbound_receiving_quantity, 
                afn_researching_quantity, afn_reserved_future_supply, afn_future_supply_buyable, created_at, 
                updated_at, status) VALUES """

                user_engine.execute(f"""DELETE FROM archived_inventory WHERE ai_date='{event_date}' AND 
                marketplace_id='{marketplace_id}'""")

                no_data = True
                for index, row in enumerate(data, index_start):
                    res = defaultdict(str, row)
                    no_data = False

                    values += f"""('{event_id}',
                                    '0',
                                    '{datetime.now().date()}',
                                    '{marketplace_id}',
                                    '{marketplace_name}',
                                    '{res['sku']}',
                                    '{res['fnsku']}',
                                    '{res['asin']}',
                                    '{remove_special_chars(res['product-name'])}',
                                    '{res['condition']}',
                                    '{res['your-price']}',
                                    '{res['mfn-listing-exists']}',
                                    '{res['afn-listing-exists']}',
                                    '{res['mfn-fulfillable-quantity']}',
                                    '{res['afn-warehouse-quantity']}',
                                    '{res['afn-fulfillable-quantity']}',
                                    '{res['afn-unsellable-quantity']}',
                                    '{res['afn-reserved-quantity']}',
                                    '{res['afn-total-quantity']}',
                                    '{res['per-unit-volume']}',
                                    '{res['afn-inbound-working-quantity']}',
                                    '{res['afn-inbound-shipped-quantity']}',
                                    '{res['afn-inbound-receiving-quantity']}',
                                    '{res['afn-researching-quantity']}',
                                    '{res['afn-reserved-future-supply']}',
                                    '{res['afn-future-supply-buyable']}',
                                    '{datetime.now().timestamp()}',
                                    '{datetime.now().timestamp()}',
                                    0)"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print("Executing %s chunk SQL to insert data in tables", constants.CHUNK_SIZE)
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            print(e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return index

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_fba_reimbursements_data":
                user_engine.execute(f"""
                    DELETE FROM reimbursements_report 
                    WHERE DATE(approval_date) BETWEEN '{event_details['data_start_time']}' AND 
                                                      '{event_details['data_end_time']}' AND 
                          marketplace_id='{marketplace_id}'
                """)

                sql = """INSERT INTO reimbursements_report (system_event_process_id, approval_date, reimbursement_id,
                case_id, amazon_order_id, reason, sku, fnsku, asin, product_name, condition_type, currency_unit, 
                amount_per_unit, amount_total, quantity_reimbursed_cash, quantity_reimbursed_inventory, 
                quantity_reimbursed_total, original_reimbursement_id, original_reimbursement_type, rr_date, 
                is_charge_done, marketplace_id, created_by, updated_by, created_at, updated_at) VALUES """

                no_data = True
                for index, column in enumerate(data, index_start):
                    res = defaultdict(str, column)
                    no_data = False

                    values += f"""('{event_id}',
                                   '{res['approval-date']}',
                                   '{res['reimbursement-id']}',
                                   '{res['case-id']}',
                                   '{res['amazon-order-id']}',
                                   '{res['reason']}',
                                   '{res['sku']}',
                                   '{res['fnsku']}',
                                   '{res['asin']}',
                                   '{remove_special_chars(res['product-name'])}',
                                   '{res['condition']}',
                                   '{res['currency-unit']}',
                                   '{res['amount-per-unit']}',
                                   '{res['amount-total']}',
                                   '{res['quantity-reimbursed-cash']}',
                                   '{res['quantity-reimbursed-inventory']}',
                                   '{res['quantity-reimbursed-total']}',
                                   '{res['original-reimbursement-id']}',
                                   '{res['original-reimbursement-type']}',
                                   '{datetime.now().date()}',
                                   0,
                                   '{marketplace_id}',
                                   '{user_id}',
                                   '{user_id}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}')"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print("Executing %s chunk SQL to insert data in tables", constants.CHUNK_SIZE)
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            print('%s', e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return start_from_id

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_brand_analytics_search_terms_report":
                data = json.loads(data)
                sql = """INSERT INTO amazon_search_terms_report (system_event_process_id, brand_id, 
                log_date, department_name, search_term, search_frequency_rank, clicked_asin, clicked_item_name, 
                click_share_rank, click_share, conversion_share, marketplace_id, marketplace, created_at, 
                updated_at) VALUES """

                if start_from_id is not None:
                    print('start_from_id is not none')
                    data = data['dataByDepartmentAndSearchTerm'][start_from_id:]
                    index_start = start_from_id + 1
                else:
                    data = data['dataByDepartmentAndSearchTerm']

                    user_engine.execute(f"""DELETE FROM amazon_search_terms_report WHERE log_date='{event_date}' AND 
                    marketplace_id='{marketplace_id}'""")

                no_data = True
                for index, row in enumerate(data, index_start):
                    no_data = False
                    values += f"""({event_id},
                                   0,
                                   '{event_date}',
                                   '{remove_special_chars(row['departmentName'])}',
                                   '{remove_special_chars(row['searchTerm'])}',
                                   {row['searchFrequencyRank']},
                                   '{row['clickedAsin']}',
                                   '{remove_special_chars(row['clickedItemName'])}',
                                   {row['clickShareRank']},
                                   {row['clickShare']},
                                   '{row['conversionShare'] if row['conversionShare'] else ''}',
                                   '{marketplace_id}',
                                   '{marketplace_name}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}')"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {constants.CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            print('%s', e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                        print(f"less than {timeout_mili_seconds} seconds")
                        return start_from_id

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_fba_inventory_planning_data":
                sql = """INSERT INTO inventory_planning_data (system_event_process_id, brand_id, log_date, 
                snapshot_date, sku, fnsku, asin, product_name, condition_type, available, pending_removal_quantity, 
                inv_age_0_to_90_days, inv_age_91_to_180_days, inv_age_181_to_270_days, inv_age_271_to_365_days, 
                inv_age_365_plus_days, currency, qty_to_be_charged_ltsf_11_mo, projected_ltsf_11_mo, 
                qty_to_be_charged_ltsf_12_mo, estimated_ltsf_next_charge, units_shipped_t7, units_shipped_t30, 
                units_shipped_t60, units_shipped_t90, alert, your_price, sales_price, lowest_price_new_plus_shipping, 
                lowest_price_used, recommended_action, healthy_inventory_level, recommended_sales_price, 
                recommended_sale_duration_days, recommended_removal_quantity, 
                estimated_cost_savings_of_recommended_actions, sell_through, item_volume, volume_unit_measurement, 
                storage_type, storage_volume, inv_marketplace, product_group, sales_rank, days_of_supply, 
                estimated_excess_quantity, weeks_of_cover_t30, weeks_of_cover_t90, featuredoffer_price, 
                sales_shipped_last_7_days, sales_shipped_last_30_days, sales_shipped_last_60_days, 
                sales_shipped_last_90_days, inv_age_0_to_30_days, inv_age_31_to_60_days, inv_age_61_to_90_days, 
                inv_age_181_to_330_days, inv_age_331_to_365_days, estimated_storage_cost_next_month, 
                inbound_quantity, inbound_working, inbound_shipped, inbound_received, no_sale_last_6_months, 
                reserved_quantity, unfulfillable_quantity, marketplace_id, marketplace, created_at, updated_at, status) 
                VALUES """

                user_engine.execute(f"""DELETE FROM inventory_planning_data WHERE log_date='{event_date}' AND 
                marketplace_id='{marketplace_id}'""")

                for index, column in enumerate(data, index_start):
                    res = defaultdict(str, column)
                    no_data = False

                    values += f"""('{event_id}',
                                   '0',
                                   '{event_date}',
                                   '{res['snapshot-date']}',
                                   '{res['sku']}',
                                   '{res['fnsku']}',
                                   '{res['asin']}',
                                   '{remove_special_chars(res['product-name'])}',
                                   '{res['condition']}',
                                   '{res['available']}',
                                   '{res['pending-removal-quantity']}',
                                   '{res['inv-age-0-to-90-days']}',
                                   '{res['inv-age-91-to-180-days']}',
                                   '{res['inv-age-181-to-270-days']}',
                                   '{res['inv-age-271-to-365-days']}',
                                   '{res['inv-age-365-plus-days']}',
                                   '{res['currency']}',
                                   '{res['qty-to-be-charged-ltsf-11-mo']}',
                                   '{res['projected-ltsf-11-mo']}',
                                   '{res['qty-to-be-charged-ltsf-12-mo']}',
                                   '{res['estimated-ltsf-next-charge']}',
                                   '{res['units-shipped-t7']}',
                                   '{res['units-shipped-t30']}',
                                   '{res['units-shipped-t60']}',
                                   '{res['units-shipped-t90']}',
                                   '{res['alert']}',
                                   '{res['your-price']}',
                                   '{res['sales-price']}',
                                   '{res['lowest-price-new-plus-shipping']}',
                                   '{res['lowest-price-used']}',
                                   '{res['recommended-action']}',
                                   '{res['healthy-inventory-level']}',
                                   '{res['recommended-sales-price']}',
                                   '{res['recommended-sale-duration-days']}',
                                   '{res['recommended-removal-quantity']}',
                                   '{res['estimated-cost-savings-of-recommended-actions']}',
                                   '{res['sell-through']}',
                                   '{res['item-volume']}',
                                   '{res['volume-unit-measurement']}',
                                   '{res['storage-type']}',
                                   '{res['storage-volume']}',
                                   '{res['marketplace']}',
                                   '{res['product-group']}',
                                   '{res['sales-rank']}',
                                   '{res['days-of-supply']}',
                                   '{res['estimated-excess-quantity']}',
                                   '{res['weeks-of-cover-t30']}',
                                   '{res['weeks-of-cover-t90']}',
                                   '{res['featuredoffer-price']}',
                                   '{res['sales-shipped-last-7-days']}',
                                   '{res['sales-shipped-last-30-days']}',
                                   '{res['sales-shipped-last-60-days']}',
                                   '{res['sales-shipped-last-90-days']}',
                                   '{res['inv-age-0-to-30-days']}',
                                   '{res['inv-age-31-to-60-days']}',
                                   '{res['inv-age-61-to-90-days']}',
                                   '{res['inv-age-181-to-330-days']}',
                                   '{res['inv-age-331-to-365-days']}',
                                   '{res['estimated-storage-cost-next-month']}',
                                   '{res['inbound-quantity']}',
                                   '{res['inbound-working']}',
                                   '{res['inbound-shipped']}',
                                   '{res['inbound-received']}',
                                   '{res['no-sale-last-6-months']}',
                                   '{res['reserved-quantity']}',
                                   '{res['unfulfillable-quantity']}',
                                   '{marketplace_id}',
                                   '{marketplace_name}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}',
                                   0)"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {constants.CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            print(e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return start_from_id

                if no_data:
                    query_success = True

            elif report_name.lower() == "get_stranded_inventory_ui_data":
                sql = """INSERT INTO stranded_inventory_data (system_event_process_id, brand_id, log_date, sku, fnsku, 
                asin, product_name, primary_action, date_stranded, date_to_take_auto_removal, status_primary, 
                status_secondary, error_message, stranded_reason, condition_type, fulfilled_by, fulfillable_qty, 
                your_price, unfulfillable_qty, reserved_quantity, inbound_shipped_qty, marketplace_id, marketplace, 
                created_at, updated_at, status) VALUES """

                user_engine.execute(f"""DELETE FROM stranded_inventory_data WHERE log_date='{event_date}' AND 
                marketplace_id='{marketplace_id}'""")

                no_data = True
                for index, column in enumerate(data, index_start):
                    res = defaultdict(str, column)
                    no_data = False

                    try:
                        date_stranded_object = datetime.strptime(res['date-stranded'], '%m/%d/%Y')
                        date_stranded = date_stranded_object.strftime('%Y/%m/%d')
                    except:
                        date_stranded = res['date-stranded']

                    if res['Date-to-take-auto-removal']:
                        try:
                            date_removal_object = datetime.strptime(res['Date-to-take-auto-removal'], '%m/%d/%Y')
                            date_removal = date_removal_object.strftime('%Y/%m/%d')
                        except:
                            date_removal = datetime.strptime(res['Date-to-take-auto-removal'], '%Y/%m/%d')
                            # date_removal = res['Date-to-take-auto-removal']
                    else:
                        date_removal = ''

                    values += f"""('{event_id}',
                                   '0',
                                   '{event_date}',
                                   '{res['sku']}',
                                   '{res['fnsku']}',
                                   '{res['asin']}',
                                   '{remove_special_chars(res['product-name'])}',
                                   '{res['primary-action']}',
                                   '{date_stranded}',
                                   '{date_removal}',
                                   '{res['status-primary']}',
                                   '{res['status-secondary']}',
                                   '{res['error-message']}',
                                   '{res['stranded-reason']}',
                                   '{res['condition']}',
                                   '{res['fulfilled-by']}',
                                   '{res['fulfillable-qty']}',
                                   '{res['your-price']}',
                                   '{res['unfulfillable-qty']}',
                                   '{res['reserved-quantity']}',
                                   '{res['inbound-shipped-qty']}',
                                   '{marketplace_id}',
                                   '{marketplace_name}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}',
                                   0)"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print(f"Executing {constants.CHUNK_SIZE} chunk SQL to insert data in tables")
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            traceback.print_exc()
                            print(e)
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    # if context.get_remaining_time_in_millis() <= timeout_mili_seconds and query_success:
                    #     print(f"less than {timeout_mili_seconds} seconds")
                    #     return start_from_id

                if no_data:
                    query_success = True

            elif report_name.lower() == 'get_fba_fulfillment_removal_order_detail_data':
                sql = f"""
                    INSERT INTO fba_removal_order_detail_report_data (request_date, request_date_n, order_id, 
                                order_type, order_status, last_updated_date, sku, fnsku, disposition, 
                                requested_quantity, cancelled_quantity, disposed_quantity, shipped_quantity, 
                                in_process_quantity, removal_fee, currency, frodrd_date, marketplace, 
                                marketplace_id, created_at, updated_at) 
                    VALUES 
                """

                for index, column in enumerate(data, index_start):
                    res = defaultdict(str, column)

                    user_engine.execute(text(f"""
                        DELETE FROM fba_removal_order_detail_report_data
                        WHERE order_id=:order_id AND 
                              sku=:sku
                    """), {'order_id': res['order-id'],
                           'sku': res['sku']})

                    values += f"""('{res['request-date']}',
                                   '{datetime.strptime(res['request-date'], '%Y-%m-%dT%H:%M:%S%z').date()}',
                                   '{res['order-id']}',
                                   '{res['order-type']}',
                                   '{res['order-status']}',
                                   '{res['last-updated-date']}',
                                   '{remove_special_chars(res['sku'])}',
                                   '{remove_special_chars(res['fnsku'])}',
                                   '{res['disposition']}',
                                   '{res['requested-quantity']}',
                                   '{res['cancelled-quantity']}',
                                   '{res['disposed-quantity']}',
                                   '{res['shipped-quantity']}',
                                   '{res['in-process-quantity']}',
                                   '{res['removal-fee']}',
                                   '{res['currency']}',
                                   '{event_date}',
                                   '{marketplace_name}',
                                   '{marketplace_id}',
                                   '{datetime.now().timestamp()}',
                                   '{datetime.now().timestamp()}')"""

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print("Executing %s chunk SQL to insert data in tables", constants.CHUNK_SIZE)
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            traceback.print_exc()
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print("less than 60 seconds")
                        return start_from_id

            elif report_name.lower() == 'get_ledger_detail_view_data':
                sql = f"""
                    INSERT INTO get_ledger_detail_view_data (system_event_process_id, request_date, marketplace_id, 
                                marketplace, sales_channel, fnsku, asin, msku, title, event_type, reference_id, 
                                quantity, fulfillment_center, disposition, reason, country, reconciled_quantity, 
                                unreconciled_quantity, created_at, updated_at, status)
                    VALUES 
                """

                for index, column in enumerate(data, index_start):
                    no_data = False
                    res = defaultdict(str, column)
                    print(res)
                    exit()

                    user_engine.execute(f"""
                        DELETE FROM get_ledger_detail_view_data
                        WHERE request_date='{parse(res['Date and Time']).date()}'
                    """)

                    values += f"""
                        ({event_id}, '{parse(res['Date and Time']).date()}', '{marketplace_id}',
                        '{marketplace_name}', '', '{remove_special_chars(res['FNSKU'])}',
                        '{remove_special_chars(res['ASIN'])}', '{remove_special_chars(res['MSKU'])}',
                        '{remove_special_chars(res['Title'])}', '{res['Event Type']}', '{res['Reference ID']}', '{res['Quantity']}',
                        '{res['Fulfillment Center']}', '{res['Disposition']}', '{res['Reason']}', '{res['Country']}',
                        '{res['Reconciled Quantity']}', '{res['Unreconciled Quantity']}',
                        '{datetime.now().timestamp()}', '{datetime.now().timestamp()}', '')
                    """

                    if index % constants.CHUNK_SIZE == 0:
                        try:
                            print("Executing %s chunk SQL to insert data in tables", constants.CHUNK_SIZE)
                            user_engine.execute(text(sql + values))
                            values, query_success, start_from_id = '', True, index
                        except Exception as e:
                            traceback.print_exc()
                            log_errors(user_engine, event_id, event_name, str(e))
                            query_success = False
                            break
                    else:
                        query_success = True
                        values += ','

                    if context.get_remaining_time_in_millis() <= timeout_mili_seconds:
                        print("less than 60 seconds")
                        return start_from_id

                if no_data:
                    query_success = True

            if update_sku_data and sku_data_dict:
                for sku, price in sku_data_dict.items():
                    user_engine.execute(f"""UPDATE TABLE sku_data SET item_price={price} WHERE sku='{sku}' """)

            if query_success:
                if values:
                    try:
                        print("Executing SQL to insert data in tables")
                        # user_engine.execute(text(sql + values.rstrip(',')))
                        # print("Report download process completed")
                        is_success = True
                    except Exception as e:
                        traceback.print_exc()
                        print("error occurred while inserting data into tables: ", e)
                        log_errors(user_engine, event_id, event_name, str(e))
                else:
                    is_success = True
                    print("Report download process completed 2")
            else:
                print("Error occurred while inserting data")

        if not is_success:
            update_record_tries(user_engine, 'PENDING', event_id)

        return is_success
    except Exception as e:
        traceback.print_exc()
        print("Exception occurred in get_sp_report_data function: ", e)
        # Guard each cleanup call so a secondary DB error never hides the real one
        try:
            log_errors(user_engine, event_id, event_name, str(e))
        except Exception as log_err:
            print("Warning: log_errors failed during error handling:", log_err)
        try:
            e_str = str(e).replace("'", "")
            cmd = f"UPDATE system_event_processes SET note='{e_str}' WHERE id={event_id}"
            print(cmd)
            user_engine.execute(text(cmd))
        except Exception as upd_err:
            print("Warning: status update failed during error handling:", upd_err)
        try:
            update_record_tries(user_engine, 'PENDING', event_id)
        except Exception as retry_err:
            print("Warning: update_record_tries failed during error handling:", retry_err)
        return False

