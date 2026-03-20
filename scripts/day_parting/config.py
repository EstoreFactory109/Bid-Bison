from amazon_ad_operations import update_keyword_bid, update_targets_bid

RULE_TYPE_AMAZON_MAPPING = {
    "keywords": update_keyword_bid,
    "targets": update_targets_bid
}
MARKETPLACE_ID_TO_TIMEZONE = {
    "A39IBJ37TRP1C6": "Australia/Sydney",  # Turkey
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
# MARKETPLACE_BY_MARKETPLACE_ID = {
# 	"A2EUQ1WTGCTBG2": "CA",
# 	"ATVPDKIKX0DER": "US",
# 	"A1AM78C64UM0Y8": "MX",
# 	"A2Q3Y263D00KWC": "BR",
# 	"A1RKKUPIHCS9HS": "ES",
# 	"A1F83G8C2ARO7P": "UK",
# 	"A13V1IB3VIYZZH": "FR",
# 	"AMEN7PMS3EDWL": "BE",
# 	"A1805IZSGTT6HS": "NL",
# 	"A1PA6795UKMFR9": "DE",
# 	"APJ6JRA9NG5V4": "IT",
# 	"A2NODRKZP88ZB9": "SE",
# 	"A1C3SOZRARQ6R3": "PL",
# 	"ARBP9OOSHTCHU": "EG",
# 	"A33AVAJ2PDY3EV": "TR",
# 	"A17E79C6D8DWNP": "SA",
# 	"A2VIGQ35RCS4UG": "AE",
# 	"A21TJRUUN4KGV": "IN",
# 	"A19VAU5U5O7RUS": "SG",
# 	"A39IBJ37TRP1C6": "AU",
# 	"A1VC38T7YXB528": "JP"
# }
# MIN_BID_BY_MARKETPLACE = {
# 	"MX": 0.1,
# 	"UK": 0.02,
# 	"DE": 0.02,
# 	"CA": 0.02,
# 	"AU": 0.02,
# 	"US": 0.02,
# 	"FR": 0.02,
# 	"ES": 0.02,
# 	"IT": 0.02,
# 	"NL": 0.02,
# 	"JP": 2.0,
# 	"AE": 0.24,
# 	"BR": 0.07,
# 	"SG": 0.02,
# 	"SE": 0.18,
# 	"IN": 1.0,
# 	"PL": 0.04,
# 	"TR": 0.05,
# 	"EG": 0.15,
# 	"SA": 0.1,
# 	"BE": 0.02,
# 	"ZA": 1.0
# }
MIN_BID_BY_MARKETPLACE = {
    "A2EUQ1WTGCTBG2": 0.02,
    "ATVPDKIKX0DER": 0.02,
    "A1AM78C64UM0Y8": 0.1,
    "A2Q3Y263D00KWC": 0.07,
    "A1RKKUPIHCS9HS": 0.02,
    "A1F83G8C2ARO7P": 0.02,
    "A13V1IB3VIYZZH": 0.02,
    "AMEN7PMS3EDWL": 0.02,
    "A1805IZSGTT6HS": 0.02,
    "A1PA6795UKMFR9": 0.02,
    "APJ6JRA9NG5V4": 0.02,
    "A2NODRKZP88ZB9": 0.18,
    "A1C3SOZRARQ6R3": 0.04,
    "ARBP9OOSHTCHU": 0.15,
    "A33AVAJ2PDY3EV": 0.05,
    "A17E79C6D8DWNP": 0.1,
    "A2VIGQ35RCS4UG": 0.24,
    "A21TJRUUN4KGV": 1.0,
    "A19VAU5U5O7RUS": 0.02,
    "A39IBJ37TRP1C6": 0.02,
    "A1VC38T7YXB528": 2.0
}
