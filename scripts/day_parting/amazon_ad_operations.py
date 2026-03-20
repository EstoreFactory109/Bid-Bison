import json
import traceback
from time import sleep
from ad_api.api.sp.keywords_v3 import KeywordsV3
from ad_api.api.sp.product_targeting_v3 import TargetsV3
from ad_api.api.sp.product_targeting import Targets
from ad_api.base.marketplaces import Marketplaces as AD_Marketplace

MARKETPLACE_MAPPING = {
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

def get_sp_keyword_list(keywords, marketplace_name, user_ad_details, campaigns=[], ad_groups=[]):

    keyword_resp_list = []
    text = ""

    try:
        keyword_obj = KeywordsV3(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        _data = keywords if keywords else ad_groups if ad_groups else campaigns

        for idx in range(0, len(_data), 999):

            try:
                if keywords:
                    print("keywords")
                    keyword_list = [x for x in _data[idx: idx+999]]

                    resp = keyword_obj.list_keywords(body={
                    "keywordIdFilter": {
                        "include": keyword_list
                    }
                }).payload

                elif ad_groups:
                    print("ad_groups")
                    keyword_list = [str(x.get("ad_group_id")) for x in _data[idx: idx+999]]

                    resp = keyword_obj.list_keywords(body={
                    "adGroupIdFilter": {
                        "include": keyword_list
                    }
                }).payload

                else:
                    print("campaigns")
                    keyword_list = _data
                    print(keyword_list)
                    resp = keyword_obj.list_keywords(body={
                        "campaignIdFilter": {
                            "include": keyword_list
                        }
                    }).payload
                    print(resp)
                keyword_resp_list.extend(resp.get("keywords", []))
            
            except Exception as e:
                print(f"get_sp_keyword_list | Error while process {keywords[idx]}: " + str(e))
            
            sleep(1)

        text = "Keywords not found" if keyword_resp_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";")
        print(f"get_sp_keyword_list | Error: {e}")   
        traceback.print_exc()
        keyword_resp_list = []

    return keyword_resp_list, text


def get_sp_target_list(keywords, marketplace_name, user_ad_details, campaigns=[], ad_groups=[]):

    target_list = []
    text = ""

    try:
        target_obj = TargetsV3(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        _data = keywords if keywords else ad_groups if ad_groups else campaigns

        for idx in range(0, len(_data), 999):

            try:
                if keywords:
                    print("keywords")
                    keyword_list = [x for x in _data[idx: idx+999]]

                    resp = target_obj.list_product_targets(body={
                        "targetIdFilter": {
                            "include": keyword_list
                        }
                    }).payload


                elif ad_groups:
                    print("ad_groups")
                    keyword_list = [str(x.get("ad_group_id")) for x in _data[idx: idx+999]]

                    resp = target_obj.list_product_targets(body={
                        "adGroupIdFilter": {
                            "include": keyword_list
                        }
                    }).payload

                else:
                    print("campaign")
                    keyword_list = _data
                    print(keyword_list)
                    # target_obj = Targets(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))
                    # resp = target_obj.list_product_targets(campaignIdFilter = ",".join(keyword_list)).payload
                    resp = target_obj.list_product_targets(body={
                        "campaignIdFilter": {
                            "include": keyword_list
                        }
                    }).payload

                target_list.extend(resp.get("targetingClauses", []))
                print(resp)
            except Exception as e:
                print(f"get_sp_target_list | Error while process {keywords[idx]}: " + str(e))
            
            sleep(1)
        text = "Targets not found" if target_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";")
        print(f"get_sp_target_list | Error: {e}")   
        traceback.print_exc()
        target_list = []

    return target_list, text


def update_keyword_bid(log_prefix, marketplace_name, campaign_data, user_ad_details, day_parting_history_logs):
    
    try:
        keyword_obj = KeywordsV3(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "keywords": []
        }
        keyword_list = campaign_data.get('updated_data', [])
        for data in keyword_list:
            if data.get("keywordId", ""):
                payload['keywords'].append(
                    {
                        'keywordId': data.get("keywordId", ""),
                        'bid': data.get("bid", "")
                    }
                )

        resp = keyword_obj.edit_keyword(body=payload).payload

        success_keyword_ids = [item.get("keywordId") for item in resp.get("keywords",{}).get("success", []) if item.get("keywordId")]
        error_list = resp.get("keywords",{}).get("error", [])
        
        result = {
            item["index"]: json.dumps(item["errors"]) for item in error_list
        }

        for idx, x in enumerate(error_list):
            keyword_list[x.get('index')]['remark'] = result.get(x.get('index'))

        for idx, erd in enumerate(day_parting_history_logs):
            if erd.get("keyword_id") in success_keyword_ids:
                day_parting_history_logs[idx]["remark"] = "SUCCESS"
            else:
                for x in keyword_list:
                    if day_parting_history_logs[idx]["keyword_id"] == x.get("keywordId"):
                        day_parting_history_logs[idx]["remark"] = x.get('remark')

        campaign_data['status'] = True if success_keyword_ids else False
    except Exception as e:
        campaign_data['status'] = False
        print(f"update keyword bid |{log_prefix} Error: {e}")
        traceback.print_exc()
        
    return campaign_data, day_parting_history_logs


def update_targets_bid(log_prefix, marketplace_name, campaign_data, user_ad_details, day_parting_history_logs):
    
    try:
        target_obj = TargetsV3(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "targetingClauses": []
        }

        for data in campaign_data.get('updated_data', []):
            if data.get("targetId", ""):
                payload['targetingClauses'].append(
                    {
                        'targetId': data.get("targetId", ""),
                        'bid': data.get("bid", "")
                    }
                )
                if data.get("state", ""):
                    payload['targetingClauses'][-1]['state'] = data.get("state", "")
        
        resp = target_obj.edit_product_targets(body=payload).payload

        success_target_ids = [item.get("targetId") for item in resp.get("targetingClauses",{}).get("success", []) if item.get("targetId")]

        for idx, erd in enumerate(day_parting_history_logs):
            if erd.get("target_id") not in success_target_ids:
                day_parting_history_logs[idx]["display_change_text"] += (", " + "Bid Process failed from Amazon side")
                day_parting_history_logs[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                day_parting_history_logs[idx]["display_change_text"] = "SUCCESS"
                day_parting_history_logs[idx]["remark"] = "SUCCESS"

        campaign_data['status'] = True if success_target_ids else False
    except Exception as e:
        campaign_data['status'] = False
        print(f"update target bid |{log_prefix} Error: {e}")
        traceback.print_exc()
        
    return campaign_data, day_parting_history_logs
