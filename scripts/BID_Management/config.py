from amazon_ad_operations import update_az_keyword_bid, \
    update_az_campaign_budget, update_az_targets_bid, update_az_ad_groups_bid, update_az_campaign_state, \
    update_az_ad_groups_state, update_az_keyword_state, update_az_targets_state

MARKETPLACE_ID_TO_TIMEZONE = {
    "A39IBJ37TRP1C6": "Australia/Sydney",  # Sydney
    "A2Q3Y263D00KWC": "America/Sao_Paulo",  # Brazil
    "A2EUQ1WTGCTBG2": "America/Toronto",  # Canada
    "A13V1IB3VIYZZH": "Europe/Paris",  # France
    "A1PA6795UKMFR9": "Europe/Berlin",  # Germany
    "A21TJRUUN4KGV": "Asia/Kolkata",  # India
    "APJ6JRA9NG5V4": "Europe/Rome",  # Italy
    "A1VC38T7YXB528": "Asia/Tokyo",  # Japan
    "A1AM78C64UM0Y8": "America/Mexico_City",  # Mexico
    "A1805IZSGTT6HS": "Europe/Amsterdam",  # Netherlands
    "A1C3SOZRARQ6R3": "Europe/Warsaw",  # Poland
    "A19VAU5U5O7RUS": "Europe/London",  # UK
    "A1RKKUPIHCS9HS": "Europe/Madrid",  # Spain
    "A2NODRKZP88ZB9": "Europe/Stockholm",  # Sweden
    "A33AVAJ2PDY3EV": "Europe/Istanbul",  # Turkey
    "A2VIGQ35RCS4UG": "Asia/Dubai",  # UAE
    "A1F83G8C2ARO7P": "Europe/London",  # UK
    "ATVPDKIKX0DER": "America/Los_Angeles"  # US
}


DB_TABLE_NAME_MAPPING = {
    "SPONSORED_PRODUCTS": {
        "column_list": """campaign_name, 
            campaign_id, 
            campaign_name, 
            campaign_status, 
            ad_group_id, 
            ad_group_name, 
            keyword_id, 
            keyword, 
            keyword_bid, 
            keyword_type, 
            match_type, 
            targeting, 
            profile_id, 
            campaign_budget_amount, 
            IFNULL(SUM(impressions), 0) AS impressions, 
            IFNULL(SUM(clicks), 0) AS clicks, 
            IFNULL(SUM(units_sold_clicks7d), 0) AS unit_ordered, 
            ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales, 
            ROUND(IFNULL(SUM(cost), 0), 2) AS spends, 
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS cpc, 
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS ctr, 
            ROUND(IFNULL((SUM(purchases14d)/SUM(impressions)), 0), 2) AS cvr, 
            ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) AS roas, 
            ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS acos,
            IFNULL(AVG(impressions), 0) AS avg_impressions, 
            IFNULL(AVG(clicks), 0) AS avg_clicks, 
            IFNULL(AVG(units_sold_clicks7d), 0) AS avg_units_sold_clicks7d, 
            ROUND(IFNULL(AVG(sales7d), 0), 2) AS avg_sales, 
            ROUND(IFNULL(AVG(cost), 0), 2) AS avg_spends, 
            ROUND(IFNULL((AVG(cost)/SUM(clicks)), 0), 2) AS avg_cpc, 
            ROUND(IFNULL((AVG(clicks)/SUM(impressions)), 0), 2) AS avg_ctr, 
            ROUND(IFNULL((AVG(purchases14d)/SUM(impressions)), 0), 2) AS avg_cvr, 
            ROUND(IFNULL((AVG(sales14d)/SUM(cost)), 0), 2) AS avg_roas, 
            ROUND(IFNULL((AVG(cost)/SUM(sales7d))*100, 0), 2) AS avg_acos""",
        "table_name": "sp_targeting_report",
        "group_column_name": "GROUP BY campaign_id",
    },
    "SP": {
        "table_name": "sp_targeting_report",
        "group_column_name": "GROUP BY campaign_id",
    },
    "SPONSORED_DISPLAY": {
        "column_list": """campaign_name, 
            campaign_id, 
            campaign_name,  
            ad_group_id,
            ad_group_name, 
            targeting_id as keyword_id,
            targeting_text as keyword,
            targeting_id as targeting,
            targeting_id,
            targeting_text,
            profile_id, 
            IFNULL(SUM(impressions), 0) AS impressions, 
            IFNULL(SUM(clicks), 0) AS clicks, 
            IFNULL(SUM(units_sold_clicks), 0) AS unit_ordered,
            ROUND(IFNULL(SUM(sales), 0), 2) AS sales,
            ROUND(IFNULL(SUM(cost), 0), 2) AS spends, 
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS cpc, 
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS ctr, 
            ROUND(IFNULL((SUM(purchases)/SUM(impressions)), 0), 2) AS cvr,
            ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS roas,
            ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS acos,
            IFNULL(AVG(impressions), 0) AS avg_impressions, 
            IFNULL(AVG(clicks), 0) AS avg_clicks, 
            IFNULL(AVG(units_sold_clicks), 0) AS avg_units_sold_clicks7d,
            ROUND(IFNULL(AVG(sales), 0), 2) AS avg_sales,
            ROUND(IFNULL(AVG(cost), 0), 2) AS avg_spends,
            ROUND(IFNULL((AVG(cost)/SUM(clicks)), 0), 2) AS avg_cpc, 
            ROUND(IFNULL((AVG(clicks)/SUM(impressions)), 0), 2) AS avg_ctr, 
            ROUND(IFNULL((AVG(purchases)/SUM(impressions)), 0), 2) AS avg_cvr,
            ROUND(IFNULL((AVG(sales)/SUM(cost)), 0), 2) AS avg_roas,
            ROUND(IFNULL((AVG(cost)/SUM(sales))*100, 0), 2) AS avg_acos""",
        "table_name": "sd_targeting_report",
        "group_column_name": "GROUP BY campaign_id",
    },
    "SPONSORED_BRANDS": {
        "column_list": """campaign_name, 
            campaign_id, 
            campaign_name, 
            campaign_status, 
            ad_group_id, 
            ad_group_name, 
            keyword_id, 
            keyword_text as keyword,
            keyword_bid, 
            keyword_type, 
            match_type,
            keyword_id as targeting,
            profile_id, 
            campaign_budget_amount, 
            IFNULL(SUM(impressions), 0) AS impressions, 
            IFNULL(SUM(clicks), 0) AS clicks, 
            IFNULL(SUM(units_sold), 0) AS unit_ordered,
            ROUND(IFNULL(SUM(sales), 0), 2) AS sales,
            ROUND(IFNULL(SUM(cost), 0), 2) AS spends, 
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS cpc, 
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS ctr, 
            ROUND(IFNULL((SUM(purchases)/SUM(impressions)), 0), 2) AS cvr,
            ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS roas,
            ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS acos,
            IFNULL(AVG(impressions), 0) AS avg_impressions, 
            IFNULL(AVG(clicks), 0) AS avg_clicks, 
            IFNULL(AVG(units_sold), 0) AS avg_units_sold_clicks7d,
            ROUND(IFNULL(AVG(sales), 0), 2) AS avg_sales,
            ROUND(IFNULL(AVG(cost), 0), 2) AS avg_spends,
            ROUND(IFNULL((AVG(cost)/SUM(clicks)), 0), 2) AS avg_cpc, 
            ROUND(IFNULL((AVG(clicks)/SUM(impressions)), 0), 2) AS avg_ctr, 
            ROUND(IFNULL((AVG(purchases)/SUM(impressions)), 0), 2) AS avg_cvr,
            ROUND(IFNULL((AVG(sales)/SUM(cost)), 0), 2) AS avg_roas,
            ROUND(IFNULL((AVG(cost)/SUM(sales))*100, 0), 2) AS avg_acos""",
        "table_name": "sb_targeting_report",
        "group_column_name": "GROUP BY campaign_id",
    }
}

RULE_TYPE_AMAZON_MAPPING = {
    "keywords": update_az_keyword_bid,
    "campaigns": update_az_campaign_budget,
    "targets": update_az_targets_bid,
    "ad_groups": update_az_ad_groups_bid,
}

BID_TYPE_AMAZON_MAPPING = {
    "keywords": update_az_keyword_state,
    "campaigns": update_az_campaign_state,
    "targets": update_az_targets_state,
    "ad_groups": update_az_ad_groups_state,
}

def decimal_to_float(value, field_type, **kwargs):
    if field_type == 'DECIMAL':
        return float(value)
    return value
