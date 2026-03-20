import traceback
import json
from ad_api.api.sp.keywords_v3 import KeywordsV3
from ad_api.api.sp.product_targeting_v3 import TargetsV3
from ad_api.api.sp.campaigns_v3 import CampaignsV3
from ad_api.api.sp.ad_groups_v3 import AdGroupsV3

from ad_api.api.sd.product_targeting import Targets as sd_targets
from ad_api.api.sd.campaigns import Campaigns as sd_campaigns
from ad_api.api.sd.ad_groups import AdGroups as sd_adgroups

from ad_api.api.sb.product_targeting import Targets as sb_targets
from ad_api.api.sb.campaigns_v4 import CampaignsV4 as sb_campaigns
from ad_api.api.sb.ad_groups_v4 import AdGroupsV4 as sb_adgroups
from ad_api.api.sb.keywords import Keywords as sb_keywords
from ad_api.base.marketplaces import Marketplaces as AD_Marketplace

CAMPAIGN_TYPE_MAPPING = {
    "SPONSORED_PRODUCTS": {
        "campaigns": CampaignsV3,
        "ad_groups": AdGroupsV3,
        "keywords": KeywordsV3,
        "targets": TargetsV3
    },
    "SPONSORED_DISPLAY": {
        "campaigns": sd_campaigns,
        "ad_groups": sd_adgroups,
        "targets": sd_targets
    },
    "SPONSORED_BRANDS": {
        "campaigns": sb_campaigns,
        "ad_groups": sb_adgroups,
        "keywords": sb_keywords,
        "targets": sb_targets
    }
}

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

def get_az_keyword_list(campaign_data, marketplace_id, user_ad_details, keyword_id=None):

    keyword_list = []
    text = ""

    try:
        campaign_type = campaign_data.get("campaign_type")
        campaign_id = campaign_data.get("campaign_id")

        keyword_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("keywords")

        if not keyword_obj:
            return [], "Keywords not found"

        keyword_obj = keyword_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_id))
        if campaign_type == 'SPONSORED_PRODUCTS':
            if keyword_id:
                keyword_list = keyword_obj.list_keywords(body={
                    "keywordIdFilter": {
                        "include": keyword_id if isinstance(keyword_id, list) else [keyword_id]
                    }
                }).payload
            else:
                keyword_list = keyword_obj.list_keywords(body={
                    "campaignIdFilter": {
                        "include": campaign_id if isinstance(campaign_id, list) else [campaign_id]
                    }
                }).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            if keyword_id:
                t = keyword_id if isinstance(keyword_id, list) else [keyword_id]
                keyword_list = keyword_obj.list_keywords(
                    keywordIdFilter = ",".join(t)
                ).payload
            else:
                t = campaign_id if isinstance(campaign_id, list) else [campaign_id]
                keyword_list = keyword_obj.list_keywords(
                    campaignIdFilter = ",".join(t)
                ).payload
        else:
            return [], "Keywords not found"

        keyword_list = keyword_list.get("keywords", []) if isinstance(keyword_list, dict) else keyword_list

        text = "Keywords not found" if keyword_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";").replace("'", " ").replace('"', '' )
        print(f"get_az_keyword_list | Error: {e}")   
        traceback.print_exc()
        # raise Exception(e)
        keyword_list = []

    return keyword_list, text


def get_az_campaign_list(campaign_data, marketplace_id, user_ad_details):

    campaign_list = {}
    text = ""

    try:
        campaign_type = campaign_data.get("campaign_type")
        campaign_id = campaign_data.get("campaign_id")

        campaign_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("campaigns")

        campaign_obj = campaign_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_id))

        if campaign_type == 'SPONSORED_PRODUCTS' or campaign_type == 'SPONSORED_BRANDS':
            campaign_list = campaign_obj.list_campaigns(body={
                "campaignIdFilter": {
                    "include": campaign_id if isinstance(campaign_id, list) else [campaign_id]
                }
            }).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            t = campaign_id if isinstance(campaign_id, list) else [campaign_id]
            campaign_list = campaign_obj.list_campaigns(
                campaignIdFilter = ",".join(t)
            ).payload

        campaign_list = campaign_list.get("campaigns", []) if isinstance(campaign_list, dict) else campaign_list

        text = "campaigns not found" if campaign_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";")
        print(f"get_az_campaign_list | Error: {e}")   
        traceback.print_exc()
        campaign_list = []

    return campaign_list, text


def get_az_ad_group_list(campaign_data, marketplace_id, user_ad_details, ad_group_id=None):

    ad_group_list = {}
    text = ""

    try:

        campaign_type = campaign_data.get("campaign_type")
        campaign_id = campaign_data.get("campaign_id")

        ad_group_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("ad_groups")

        ad_group_obj = ad_group_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_id))

        if campaign_type == 'SPONSORED_PRODUCTS' or campaign_type == 'SPONSORED_BRANDS':
            if ad_group_id:
                ad_group_list = ad_group_obj.list_ad_groups(body={
                    "adGroupIdFilter": {
                        "include": ad_group_id if isinstance(ad_group_id, list) else [ad_group_id]
                    }
                }).payload
            else:
                ad_group_list = ad_group_obj.list_ad_groups(body={
                    "campaignIdFilter": {
                        "include": campaign_id if isinstance(campaign_id, list) else [campaign_id]
                    }
                }).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            if ad_group_id:
                t = ad_group_id if isinstance(ad_group_id, list) else [ad_group_id]
                ad_group_list = ad_group_obj.list_ad_groups(
                    adGroupIdFilter = ", ".join(t)
                ).payload
            else:
                t = campaign_id if isinstance(campaign_id, list) else [campaign_id]
                ad_group_list = ad_group_obj.list_ad_groups(
                    campaignIdFilter = ", ".join(t)
                ).payload
        else:
            return [], "ad_groups not found"
        

        ad_group_list = ad_group_list.get("adGroups", []) if isinstance(ad_group_list, dict) else ad_group_list

        text = "ad_groups not found" if ad_group_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";")
        print(f"get_az_ad_group_list | Error: {e}")   
        traceback.print_exc()
        ad_group_list = []

    return ad_group_list, text


def get_az_target_list(campaign_data, marketplace_id, user_ad_details, target_id=None):

    target_list = []
    text = ""

    try:
        campaign_type = campaign_data.get("campaign_type")
        campaign_id = campaign_data.get("campaign_id")

        target_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("targets")

        target_obj = target_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_id))

        if campaign_type == 'SPONSORED_PRODUCTS':
            if target_id:
                target_list = target_obj.list_product_targets(body={
                    "targetIdFilter": {
                        "include": [target_id]
                    }
                }).payload
            else:
                target_list = target_obj.list_product_targets(body={
                    "campaignIdFilter": {
                        "include": [campaign_id]
                    }
                }).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            if target_id:
                target_list.append(
                    target_obj.get_products_target(
                        targetId=target_id
                    ).payload
                )
            else:
                target_obj.list_products_targets(body=json.dumps({
                    "filters": [{
                        "filterType": "CAMPAIGN_ID",
                        "values": [campaign_id]
                    }]
                })).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            if target_id:
                target_list = target_obj.list_products_targets(
                    targetIdFilter = f"{target_id}"
                ).payload
            else:
                target_list = target_obj.list_products_targets(
                    campaignIdFilter = f"{campaign_id}"
                ).payload

        else:
            return [], "targets not found"

        if campaign_type == 'SPONSORED_PRODUCTS':
            target_list = target_list.get("targetingClauses", []) if isinstance(target_list, dict) else target_list
        else:
            target_list = target_list.get("targets", []) if isinstance(target_list, dict) else target_list


        text = "targets not found" if target_list == [] else ""

    except Exception as e:
        text = f"Amazon side issue | {e}".replace(",", ";")
        print(f"get_az_target_list | Error: {e}")   
        traceback.print_exc()
        target_list = []

    return target_list, text


def update_az_keyword_bid(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details, execution_rule_details, applied_rule_details):
    
    try:

        keyword_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("keywords")

        keyword_obj = keyword_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "keywords": []
        }
        if campaign_type == 'SPONSORED_PRODUCTS':
            for data in campaign_data.get('updated_data', []):
                if data.get("keywordId", ""):
                    payload['keywords'].append(
                        {
                            'keywordId': data.get("keywordId", ""),
                            'bid': data.get("bid", "")
                        }
                    )
                    if data.get("state", ""):
                        payload['keywords'][-1]['state'] = data.get("state", "")

            
            resp = keyword_obj.edit_keyword(body=payload).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("keywordId", ""):
                    payload.append(
                        {
                            "keywordId": data.get("keywordId", ""),
                            "adGroupId": data.get("adGroupId", ""),
                            "campaignId": data.get("campaignId", ""),
                            "bid": data.get("bid")
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = keyword_obj.edit_keywords(body=json.dumps(payload)).payload
        else:
            campaign_data, execution_rule_details, applied_rule_details


        # list of success fully updated keywords
        success_keyword_ids = []
        if campaign_type == 'SPONSORED_PRODUCTS':
            success_keyword_ids = [item.get("keywordId") for item in resp.get("keywords",{}).get("success", []) if item.get("keywordId")]
        elif campaign_type == 'SPONSORED_BRANDS':
            success_keyword_ids = [item.get("keywordId") for item in resp if item.get("code") == 'SUCCESS']

        # dict of {index:errors} that were failed while update on amazon 
        if campaign_type == 'SPONSORED_PRODUCTS':
            failed_keyword_errors = {item.get("index"): json.dumps(item.get("errors",[])) for item in resp.get("keywords",{}).get("error", [])}

            # dict of {keyword:index} created based on dict of {index:errors}
            failed_keyword_ids = {campaign_data['updated_data'][x].get('keywordId'):x for x in failed_keyword_errors}
        elif campaign_type == 'SPONSORED_BRANDS':
            failed_keyword_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_keyword_ids = {campaign_data['updated_data'][x].get('keywordId'):x for x in failed_keyword_errors}

        for idx, erd in enumerate(execution_rule_details):

            # getting keyword_id from execution_rule_details -> from keyword_id get index of failed_keyword_errors -> from index of failed_keyword_errors get error details
            failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))

            if erd.get("keyword_id") in list(failed_keyword_ids.keys()):
                execution_rule_details[idx]["message"] = failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["remark"] = failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))
            #     execution_rule_details[idx]["display_change_text"] = "FAILED"

            if erd.get("keyword_id") in success_keyword_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"
            else:
                execution_rule_details[idx]["message"] = failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["remark"] = failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"
                execution_rule_details[idx]["message"] = "Keyword failed to pass filtered" if not execution_rule_details[idx]["message"] else execution_rule_details[idx]["message"]
                execution_rule_details[idx]["remark"] = "Keyword failed to pass filtered" if not execution_rule_details[idx]["remark"] else execution_rule_details[idx]["remark"]

        for idx, erd in enumerate(applied_rule_details):
            if erd.get("keyword_id") not in success_keyword_ids:
                applied_rule_details[idx]["display_change_text"] = "FAILED"
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update keyword bid | Error: {e}")
        traceback.print_exc()
        
    return campaign_data, execution_rule_details, applied_rule_details


def update_az_targets_bid(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details, execution_rule_details, applied_rule_details):
    
    try:
        target_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)

        target_obj = target_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "targetingClauses": []
        }
        if campaign_type == 'SPONSORED_PRODUCTS':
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
        elif campaign_type == 'SPONSORED_BRANDS':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("targetId", ""):
                    payload.append(
                        {
                            "targetId": data.get("targetId", ""),
                            "adGroupId": data.get("adGroupId", ""),
                            "campaignId": data.get("campaignId", ""),
                            "bid": data.get("bid")
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = target_obj.edit_products_targets(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("targetId", ""):
                    payload.append(
                        {
                            "targetId": data.get("targetId", ""),
                            "bid": data.get("bid")
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = target_obj.edit_products_targets(body=json.dumps(payload)).payload

        
        if campaign_type in ('SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
            success_target_ids = [item.get("targetId") for item in resp.get("targetingClauses",{}).get("success", []) if item.get("targetId")] 
            failed_target_errors = {str(item.get("index")): json.dumps(item.get("errors",[])) for item in resp.get("targetingClauses",{}).get("error", [])}
            failed_target_ids = {campaign_data['updated_data'][x].get('targetId'):x for x in failed_target_errors}
        else:
            success_target_ids = [item.get("targetId") for item in resp if item.get("code") == 'SUCCESS']
            failed_target_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}
            failed_target_ids = {campaign_data['updated_data'][x].get('targetId'):x for x in failed_target_errors}

        

        for idx, erd in enumerate(execution_rule_details):
            
            if erd.get("target_id") in list(failed_target_ids.keys()):
                execution_rule_details[idx]["message"] = failed_target_errors.get(failed_target_ids.get(erd.get("target_id")))
                execution_rule_details[idx]["remark"] = failed_target_errors.get(failed_target_ids.get(erd.get("target_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"
            
            elif erd.get("target_id") in success_target_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"


        for idx, erd in enumerate(applied_rule_details):
            if erd.get("target_id") not in success_target_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Bid Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update target bid | Error: {e}")
        traceback.print_exc()
        
    return campaign_data, execution_rule_details, applied_rule_details


def update_az_campaign_budget(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details, execution_rule_details, applied_rule_details):
    
    try:
        campaign_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)

        campaign_obj = campaign_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "campaigns": []
        } if campaign_type not in ("SPONSORED_DISPLAY") else []
        
        
        if campaign_type == 'SPONSORED_PRODUCTS':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload['campaigns'].append(
                    {
                        'campaignId': data.get("campaignId", ""),
                        'budget': {
                            'budgetType': data.get('budgetType'),
                            'budget': data.get('budget')
                        }
                    }
                )
                if data.get("state", ""):
                    payload['campaigns'][-1]['state'] = data.get("state", "")
                
                resp = campaign_obj.edit_campaigns(body=payload).payload

        elif campaign_type == 'SPONSORED_BRANDS':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload["campaigns"].append(
                    {
                        'campaignId': data.get("campaignId", ""),
                        'budget': data.get("budget")
                    }
                )
                if data.get("state", ""):
                    payload["campaigns"][-1]['state'] = data.get("state", "")
                resp = campaign_obj.edit_campaigns(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload.append(
                    {
                        'budget': data.get("budget"),
                        'campaignId': data.get("campaignId"),
                    }
                )
                if data.get("state", ""):
                    payload[-1]['state'] = data.get("state", "")
                resp = campaign_obj.edit_campaigns(body=json.dumps(payload)).payload
        
        if campaign_type != "SPONSORED_DISPLAY":
            success_campaign_ids = [item.get("campaignId") for item in resp.get("campaigns",{}).get("success", []) if item.get("campaignId")]
        else:
            success_campaign_ids = [item.get("campaignId") for item in resp if item.get("code") == 'SUCCESS']
        
        if campaign_type != "SPONSORED_DISPLAY":
            failed_campaign_errors = {str(item.get("index")): json.dumps(item.get("errors",[])) for item in resp.get("campaigns",{}).get("error", [])}

            failed_campaign_ids = {campaign_data['updated_data'][x].get('campaignId'):x for x in failed_campaign_errors}
        else:
            failed_campaign_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_campaign_ids = {campaign_data['updated_data'][x].get('campaignId'):x for x in failed_campaign_errors}

        for idx, erd in enumerate(execution_rule_details):

            if erd.get("campaign_id") in list(failed_campaign_ids.keys()):
                execution_rule_details[idx]["message"] = failed_campaign_errors.get(failed_campaign_ids.get(erd.get("campaign_id")))
                execution_rule_details[idx]["remark"] = failed_campaign_errors.get(failed_campaign_ids.get(erd.get("campaign_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"

            elif erd.get("campaign_id") in success_campaign_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"


        for idx, erd in enumerate(applied_rule_details):
            if erd.get("campaign_id") not in success_campaign_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Budget Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Budget Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update campaign bid | Error: {e}")
        traceback.print_exc()
        
    return campaign_data, execution_rule_details, applied_rule_details


def update_az_ad_groups_bid(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details, execution_rule_details, applied_rule_details):
    
    try:
        ad_group_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)

        ad_group_obj = ad_group_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "adGroups": []
        }
        if campaign_type == 'SPONSORED_PRODUCTS':
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", ""):
                    payload['adGroups'].append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            'defaultBid': data.get("defaultBid", "")
                        }
                    )
                    if data.get("state", ""):
                        payload['adGroups'][-1]['state'] = data.get("state", "")
            
            resp = ad_group_obj.edit_ad_groups(body=payload).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", "") and data.get("state", ""):
                    payload['adGroups'].append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            "state": data.get("state", "")
                        }
                    )
            resp = ad_group_obj.update_ad_groups(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", ""):
                    payload.append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            'defaultBid': data.get("defaultBid", "")
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")
            resp = ad_group_obj.edit_ad_groups(body=json.dumps(payload)).payload

        if campaign_type in ('SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
            success_ad_group_ids = [item.get("adGroupId") for item in resp.get("adGroups",{}).get("success", []) if item.get("adGroupId")]

            failed_ad_group_errors = {str(item.get("index")): json.dumps(item.get("errors",[])) for item in resp.get("adGroups",{}).get("error", [])}

            failed_ad_group_ids = {campaign_data['updated_data'][x].get('adGroupId'):x for x in failed_ad_group_errors}
        else:
            success_ad_group_ids = [item.get("keywordId") for item in resp if item.get("code") == 'SUCCESS']
            failed_ad_group_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_ad_group_ids = {campaign_data['updated_data'][x].get('keywordId'):x for x in failed_ad_group_errors}

        for idx, erd in enumerate(execution_rule_details):
            if erd.get("ad_group_id") in list(failed_ad_group_ids.keys()):
                execution_rule_details[idx]["message"] = failed_ad_group_errors.get(failed_ad_group_ids.get(erd.get("ad_group_id")))
                execution_rule_details[idx]["remark"] = failed_ad_group_errors.get(failed_ad_group_ids.get(erd.get("ad_group_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"
            elif erd.get("ad_group_id") in success_ad_group_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"


        for idx, erd in enumerate(applied_rule_details):
            if erd.get("ad_group_id") not in success_ad_group_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Bid Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update adGroups bid | Error: {e}")
        traceback.print_exc()
        
    return campaign_data, execution_rule_details, applied_rule_details




def update_az_campaign_state(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details,
                             execution_rule_details, applied_rule_details, state):
    try:
        campaign_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)

        campaign_obj = campaign_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "campaigns": []
        } if campaign_type not in ("SPONSORED_DISPLAY") else []

        if campaign_type == 'SPONSORED_PRODUCTS':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload['campaigns'].append(
                    {
                        'campaignId': data.get("campaignId", ""),
                        'state': state,
                        "tags": {
                            "property1": "dashboard"
                        }
                    }
                )
                if data.get("state", ""):
                    payload['campaigns'][-1]['state'] = data.get("state", "")

                resp = campaign_obj.edit_campaigns(body=payload).payload

        elif campaign_type == 'SPONSORED_BRANDS':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload["campaigns"].append(
                    {
                        'campaignId': data.get("campaignId", ""),
                        'state': state
                    }
                )
                if data.get("state", ""):
                    payload["campaigns"][-1]['state'] = data.get("state", "")
                resp = campaign_obj.edit_campaigns(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            # for data in campaign_data.get('updated_data', []):
            data = campaign_data.get('updated_data', {})
            if data.get("campaignId", ""):
                payload.append(
                    {
                        'state': state,
                        'campaignId': data.get("campaignId"),
                    }
                )
                if data.get("state", ""):
                    payload[-1]['state'] = data.get("state", "")
                resp = campaign_obj.edit_campaigns(body=json.dumps(payload)).payload

        if campaign_type != "SPONSORED_DISPLAY":
            success_campaign_ids = [item.get("campaignId") for item in resp.get("campaigns", {}).get("success", []) if
                                    item.get("campaignId")]
        else:
            success_campaign_ids = [item.get("campaignId") for item in resp if item.get("code") == 'SUCCESS']

        if campaign_type != "SPONSORED_DISPLAY":
            failed_campaign_errors = {str(item.get("index")): json.dumps(item.get("errors", [])) for item in
                                      resp.get("campaigns", {}).get("error", [])}
            try:
                failed_campaign_ids = {campaign_data['updated_data'][x].get('campaignId'): x for x in
                                       failed_campaign_errors}
            except:
                failed_campaign_ids = {
                    campaign_data['updated_data'].get('campaignId'): failed_campaign_errors.get(x) for x in
                    failed_campaign_errors
                }
        else:
            failed_campaign_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_campaign_ids = {campaign_data['updated_data'][x].get('campaignId'): x for x in
                                   failed_campaign_errors}

        for idx, erd in enumerate(execution_rule_details):

            if erd.get("campaign_id") in list(failed_campaign_ids.keys()):
                execution_rule_details[idx]["message"] = failed_campaign_errors.get(
                    failed_campaign_ids.get(erd.get("campaign_id")))
                execution_rule_details[idx]["remark"] = failed_campaign_errors.get(
                    failed_campaign_ids.get(erd.get("campaign_id")))
                if not execution_rule_details[idx]["remark"]:
                    error_ap = json.loads(failed_campaign_ids.get(erd.get("campaign_id")))
                    execution_rule_details[idx]["remark"] = error_ap[0]['errorValue']['budgetError']['reason']
                    execution_rule_details[idx]["message"] = error_ap[0]['errorValue']['budgetError']['message']
                execution_rule_details[idx]["display_change_text"] = "FAILED"

            elif erd.get("campaign_id") in success_campaign_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"

        for idx, erd in enumerate(applied_rule_details):
            if erd.get("campaign_id") not in success_campaign_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Budget Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Budget Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update campaign bid | Error: {e}")
        traceback.print_exc()

    return campaign_data, execution_rule_details, applied_rule_details


def update_az_ad_groups_state(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details,
                              execution_rule_details, applied_rule_details, state):
    try:
        ad_group_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)

        ad_group_obj = ad_group_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "adGroups": []
        }
        if campaign_type == 'SPONSORED_PRODUCTS':
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", ""):
                    payload['adGroups'].append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            'state': state
                        }
                    )
                    if data.get("state", ""):
                        payload['adGroups'][-1]['state'] = data.get("state", "")

            resp = ad_group_obj.edit_ad_groups(body=payload).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", "") and data.get("state", ""):
                    payload['adGroups'].append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            "state": data.get("state", "")
                        }
                    )
            resp = ad_group_obj.update_ad_groups(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("adGroupId", ""):
                    payload.append(
                        {
                            'adGroupId': data.get("adGroupId", ""),
                            'state': state
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")
            resp = ad_group_obj.edit_ad_groups(body=json.dumps(payload)).payload

        if campaign_type in ('SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
            success_ad_group_ids = [item.get("adGroupId") for item in resp.get("adGroups", {}).get("success", []) if
                                    item.get("adGroupId")]

            failed_ad_group_errors = {str(item.get("index")): json.dumps(item.get("errors", [])) for item in
                                      resp.get("adGroups", {}).get("error", [])}

            failed_ad_group_ids = {campaign_data['updated_data'][x].get('adGroupId'): x for x in failed_ad_group_errors}
        else:
            success_ad_group_ids = [item.get("keywordId") for item in resp if item.get("code") == 'SUCCESS']
            failed_ad_group_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_ad_group_ids = {campaign_data['updated_data'][x].get('keywordId'): x for x in failed_ad_group_errors}

        for idx, erd in enumerate(execution_rule_details):
            if erd.get("ad_group_id") in list(failed_ad_group_ids.keys()):
                execution_rule_details[idx]["message"] = failed_ad_group_errors.get(
                    failed_ad_group_ids.get(erd.get("ad_group_id")))
                execution_rule_details[idx]["remark"] = failed_ad_group_errors.get(
                    failed_ad_group_ids.get(erd.get("ad_group_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"
            elif erd.get("ad_group_id") in success_ad_group_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"

        for idx, erd in enumerate(applied_rule_details):
            if erd.get("ad_group_id") not in success_ad_group_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Bid Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update adGroups bid | Error: {e}")
        traceback.print_exc()

    return campaign_data, execution_rule_details, applied_rule_details


def update_az_keyword_state(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details,
                            execution_rule_details, applied_rule_details, state):
    try:

        keyword_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get("keywords")

        keyword_obj = keyword_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))

        payload = {
            "keywords": []
        }
        target_data = None
        if campaign_type == 'SPONSORED_PRODUCTS':

            payload_target = {
                "targetingClauses": []
            }
            state1 = "ENABLED" if state == "enabled" else "PAUSED"
            for data in campaign_data.get('updated_data', []):
                if data.get('campaign_targeting_type') == "AUTO":
                    target_data = True
                    payload_target['targetingClauses'].append(
                        {
                            'targetId': data.get('keywordId', ""),
                            'state': state1
                        }
                    )
                else:
                    if data.get("keywordId", ""):
                        payload['keywords'].append(
                            {
                                'keywordId': data.get("keywordId", ""),
                                'state': state1
                            }
                        )
                        # if data.get("state", ""):
                        #     payload['keywords'][-1]['state'] = data.get("state", "")

            if target_data:
                target_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get('targets')
                target_obj = target_obj(credentials=user_ad_details,
                                        marketplace=MARKETPLACE_MAPPING.get(marketplace_name))
                resp = target_obj.edit_product_targets(body=payload_target).payload
                if campaign_type in ('SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
                    success_target_ids = [item.get("targetId") for item in
                                          resp.get("targetingClauses", {}).get("success", [])
                                          if item.get("targetId")]
                    failed_target_errors = {str(item.get("index")): json.dumps(item.get("errors", [])) for item in
                                            resp.get("targetingClauses", {}).get("error", [])}
                    failed_target_ids = {campaign_data['updated_data'][x].get('targetId'): x for x in
                                         failed_target_errors}
                else:
                    success_target_ids = [item.get("targetId") for item in resp if item.get("code") == 'SUCCESS']
                    failed_target_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if
                                            x.get("code") != 'SUCCESS'}
                    failed_target_ids = {campaign_data['updated_data'][x].get('targetId'): x for x in
                                         failed_target_errors}
                for idx, erd in enumerate(execution_rule_details):

                    if erd.get('keyword_id') in list(failed_target_ids.keys()):
                        execution_rule_details[idx]["message"] = failed_target_errors.get(
                            failed_target_ids.get(erd.get('keyword_id')))
                        execution_rule_details[idx]["remark"] = failed_target_errors.get(
                            failed_target_ids.get(erd.get('keyword_id')))
                        execution_rule_details[idx]["display_change_text"] = "FAILED"

                    elif erd.get('keyword_id') in success_target_ids:
                        execution_rule_details[idx]["message"] = "SUCCESS"
                        execution_rule_details[idx]["remark"] = "SUCCESS"
                        execution_rule_details[idx]["display_change_text"] = "SUCCESS"

                for idx, erd in enumerate(applied_rule_details):
                    if erd.get('keyword_id') not in success_target_ids:
                        applied_rule_details[idx]["display_change_text"] += (
                                ", " + "Bid Process failed from Amazon side")
                        applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
                    else:
                        applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                        applied_rule_details[idx]["remark"] = "SUCCESS"
                return campaign_data, execution_rule_details, applied_rule_details

            else:
                resp = keyword_obj.edit_keyword(body=payload).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("keywordId", ""):
                    payload.append(
                        {
                            "keywordId": data.get("keywordId", ""),
                            "adGroupId": data.get("adGroupId", ""),
                            "campaignId": data.get("campaignId", ""),
                            "bid": data.get("bid")
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = keyword_obj.edit_keywords(body=json.dumps(payload)).payload
        else:
            campaign_data, execution_rule_details, applied_rule_details

        # list of success fully updated keywords
        success_keyword_ids = []
        if campaign_type == 'SPONSORED_PRODUCTS':
            success_keyword_ids = [item.get("keywordId") for item in resp.get("keywords", {}).get("success", []) if
                                   item.get("keywordId")]
        elif campaign_type == 'SPONSORED_BRANDS':
            success_keyword_ids = [item.get("keywordId") for item in resp if item.get("code") == 'SUCCESS']

        # dict of {index:errors} that were failed while update on amazon
        if campaign_type == 'SPONSORED_PRODUCTS':
            failed_keyword_errors = {item.get("index"): json.dumps(item.get("errors", [])) for item in
                                     resp.get("keywords", {}).get("error", [])}

            # dict of {keyword:index} created based on dict of {index:errors}
            failed_keyword_ids = {campaign_data['updated_data'][x].get('keywordId'): x for x in failed_keyword_errors}
        elif campaign_type == 'SPONSORED_BRANDS':
            failed_keyword_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}

            failed_keyword_ids = {campaign_data['updated_data'][x].get('keywordId'): x for x in failed_keyword_errors}

        for idx, erd in enumerate(execution_rule_details):

            # getting keyword_id from execution_rule_details -> from keyword_id get index of failed_keyword_errors -> from index of failed_keyword_errors get error details
            failed_keyword_errors.get(failed_keyword_ids.get(erd.get("keyword_id")))

            if erd.get("keyword_id") in list(failed_keyword_ids.keys()):
                execution_rule_details[idx]["message"] = failed_keyword_errors.get(
                    failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["remark"] = failed_keyword_errors.get(
                    failed_keyword_ids.get(erd.get("keyword_id")))
            #     execution_rule_details[idx]["display_change_text"] = "FAILED"

            if erd.get("keyword_id") in success_keyword_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"
            else:
                execution_rule_details[idx]["message"] = failed_keyword_errors.get(
                    failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["remark"] = failed_keyword_errors.get(
                    failed_keyword_ids.get(erd.get("keyword_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"
                execution_rule_details[idx]["message"] = "Keyword failed to pass filtered" if not \
                    execution_rule_details[idx]["message"] else execution_rule_details[idx]["message"]
                execution_rule_details[idx]["remark"] = "Keyword failed to pass filtered" if not \
                    execution_rule_details[idx]["remark"] else execution_rule_details[idx]["remark"]

        for idx, erd in enumerate(applied_rule_details):
            if erd.get("keyword_id") not in success_keyword_ids:
                applied_rule_details[idx]["display_change_text"] = "FAILED"
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update keyword bid | Error: {e}")
        traceback.print_exc()

    return campaign_data, execution_rule_details, applied_rule_details


def update_az_targets_state(campaign_type, rule_type, campaign_data, marketplace_name, user_ad_details,
                            execution_rule_details, applied_rule_details, state, payloads={"targetingClauses": []}):
    try:
        target_obj = CAMPAIGN_TYPE_MAPPING.get(campaign_type, {}).get(rule_type)
        target_obj = target_obj(credentials=user_ad_details, marketplace=MARKETPLACE_MAPPING.get(marketplace_name))
        payload = payloads
        # payload = {
        #     "targetingClauses": []
        # }
        if campaign_type == 'SPONSORED_PRODUCTS':
            if not payload['targetingClauses']:
                for data in campaign_data.get('updated_data', []):
                    state1 = "ENABLED" if state == "enabled" else "PAUSED"
                    if data.get("targetId", ""):
                        payload['targetingClauses'].append(
                            {
                                'targetId': data.get("targetId", ""),
                                'state': state1
                            }
                        )
                        # if data.get("state", ""):
                        #     payload['targetingClauses'][-1]['state'] = data.get("state", "")

            resp = target_obj.edit_product_targets(body=payload).payload
        elif campaign_type == 'SPONSORED_BRANDS':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("targetId", ""):
                    payload.append(
                        {
                            "targetId": data.get("targetId", ""),
                            "adGroupId": data.get("adGroupId", ""),
                            "campaignId": data.get("campaignId", ""),
                            "state": state
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = target_obj.edit_products_targets(body=payload).payload
        elif campaign_type == 'SPONSORED_DISPLAY':
            payload = []
            for data in campaign_data.get('updated_data', []):
                if data.get("targetId", ""):
                    payload.append(
                        {
                            "targetId": data.get("targetId", ""),
                            "state": state
                        }
                    )
                    if data.get("state", ""):
                        payload[-1]['state'] = data.get("state", "")

            resp = target_obj.edit_products_targets(body=json.dumps(payload)).payload

        if campaign_type in ('SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'):
            success_target_ids = [item.get("targetId") for item in resp.get("targetingClauses", {}).get("success", [])
                                  if item.get("targetId")]
            failed_target_errors = {str(item.get("index")): json.dumps(item.get("errors", [])) for item in
                                    resp.get("targetingClauses", {}).get("error", [])}
            failed_target_ids = {campaign_data['updated_data'][x].get('targetId'): x for x in failed_target_errors}
        else:
            success_target_ids = [item.get("targetId") for item in resp if item.get("code") == 'SUCCESS']
            failed_target_errors = {idx: json.dumps(x) for idx, x in enumerate(resp) if x.get("code") != 'SUCCESS'}
            failed_target_ids = {campaign_data['updated_data'][x].get('targetId'): x for x in failed_target_errors}

        for idx, erd in enumerate(execution_rule_details):

            if erd.get("target_id") in list(failed_target_ids.keys()):
                execution_rule_details[idx]["message"] = failed_target_errors.get(
                    failed_target_ids.get(erd.get("target_id")))
                execution_rule_details[idx]["remark"] = failed_target_errors.get(
                    failed_target_ids.get(erd.get("target_id")))
                execution_rule_details[idx]["display_change_text"] = "FAILED"

            elif erd.get("target_id") in success_target_ids:
                execution_rule_details[idx]["message"] = "SUCCESS"
                execution_rule_details[idx]["remark"] = "SUCCESS"
                execution_rule_details[idx]["display_change_text"] = "SUCCESS"

        for idx, erd in enumerate(applied_rule_details):
            if erd.get("target_id") not in success_target_ids:
                applied_rule_details[idx]["display_change_text"] += (", " + "Bid Process failed from Amazon side")
                applied_rule_details[idx]["remark"] += (", " + "Bid Process failed from Amazon side")
            else:
                applied_rule_details[idx]["display_change_text"] = "SUCCESS"
                applied_rule_details[idx]["remark"] = "SUCCESS"

    except Exception as e:
        print(f"update target bid | Error: {e}")
        traceback.print_exc()

    return campaign_data, execution_rule_details, applied_rule_details
