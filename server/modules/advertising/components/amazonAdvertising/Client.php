<?php

namespace app\modules\advertising\components\amazonAdvertising;


use app\components\LogHelper;
use yii\behaviors\AttributeTypecastBehavior;
use yii\helpers\Json;

/**
 * Class Client
 * @package Client.php
 */
class Client
{
    private $config = [
        "clientId" => null,
        "clientSecret" => null,
        "region" => null,
        "apiType" => null,
        "apiVersion" => "v2",
        "accessToken" => null,
        "refreshToken" => null,
        "sandbox" => false
    ];

    private $apiVersion = null;
    private $applicationVersion = null;
    private $userAgent = null;
    private $endpoint = null;
    public  $apiType = null;
    private $tokenUrl = null;
    private $requestId = null;
    private $endpoints = null;
    private $logHelperObj = null;
    private $versionStrings = null;
    /**
     * Valid version 2 api types `sp` for sponsored products, `hsa` for sponsored brands, `ds` for sponsored display
     * @var array
     */
    private $v2ApiTypes = [
        'sp', // Sponsored Products
        'hsa', // Sponsored Brands
        'sd', // Sponsored Display
    ];

    public $profileId = null;

    /**
     * Client constructor.
     * @param $config
     * @throws \Exception
     */
    public function __construct($config)
    {
        $this->logHelperObj = (new LogHelper());

        $regions = new Regions();
        $this->endpoints = $regions->endpoints;

        $versions = new Versions();
        $this->versionStrings = $versions->versionStrings;

        $this->apiVersion = (isset($config['apiVersion']) && empty($config['apiVersion'])) ? $config['apiVersion'] : $this->versionStrings["apiVersion"];
        $this->applicationVersion = $this->versionStrings["applicationVersion"];
        $this->userAgent = "AdvertisingAPI PHP Client Library v{$this->applicationVersion}";
        if(isset($config['apiType']) && !is_null($config['apiType']) && in_array($config['apiType'], $this->v2ApiTypes)) {
            $this->apiType = $config['apiType'];
        }
        $this->_validateConfig($config);
        $this->_validateConfigParameters();
        $this->_setEndpoints();

        if (is_null($this->config["accessToken"]) && !is_null($this->config["refreshToken"])) {
            /* convenience */
            $this->doRefreshToken();
        }
    }

    /**
     * @return array
     * @throws \Exception
     */
    public function doRefreshToken()
    {
        $headers = [
            "Content-Type: application/x-www-form-urlencoded;charset=UTF-8",
            "User-Agent: {$this->userAgent}"
        ];

        $refresh_token = rawurldecode($this->config["refreshToken"]);

        $params = [
            "grant_type" => "refresh_token",
            "refresh_token" => $refresh_token,
            "client_id" => $this->config["clientId"],
            "client_secret" => $this->config["clientSecret"]
        ];

        $data = "";
        foreach ($params as $k => $v) {
            $data .= "{$k}=" . rawurlencode($v) . "&";
        }

        $url = "https://{$this->tokenUrl}";

        $request = new CurlRequest();
        $request->setOption(CURLOPT_URL, $url);
        $request->setOption(CURLOPT_HTTPHEADER, $headers);
        $request->setOption(CURLOPT_USERAGENT, $this->userAgent);
        $request->setOption(CURLOPT_POST, true);
        $request->setOption(CURLOPT_POSTFIELDS, rtrim($data, "&"));

        $response = $this->_executeRequest($request);
        $response_array = Json::decode($response["response"], true);
        if (array_key_exists("access_token", $response_array)) {
            $this->config["accessToken"] = $response_array["access_token"];
        } else {
            $this->_logAndThrow("Unable to refresh token. 'access_token' not found in response. " . print_r($response, true));
        }

        return $response;
    }

    /**
     * @return array
     * @throws \Exception
     */
    public function listProfiles()
    {
        return $this->_operation("profiles");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function registerProfile($data)
    {
        return $this->_operation("profiles/register", $data, "PUT");
    }

    /**
     * @param $profileId
     * @return array
     * @throws \Exception
     */
    public function registerProfileStatus($profileId)
    {
        return $this->_operation("profiles/register/{$profileId}/status");
    }

    /**
     * @param $profileId
     * @return array
     * @throws \Exception
     */
    public function getProfile($profileId)
    {
        return $this->_operation("profiles/{$profileId}");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateProfiles($data)
    {
        return $this->_operation("profiles", $data, "PUT");
    }

    /**
     * @param $campaignId
     * @return array
     * @throws \Exception
     */
    public function getCampaign($campaignId)
    {
        return $this->_operation("campaigns/{$campaignId}");
    }

    /**
     * @param $campaignId
     * @return array
     * @throws \Exception
     */
    public function getCampaignEx($campaignId)
    {
        return $this->_operation("campaigns/extended/{$campaignId}");
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function createCampaigns($data, $type = null)
    {
        return $this->_operation("campaigns", $data, "POST", $type);
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function updateCampaigns($data, $type = null)
    {
        return $this->_operation("campaigns", $data, "PUT", $type);
    }

    /**
     * @param $campaignId
     * @return array
     * @throws \Exception
     */
    public function archiveCampaign($campaignId)
    {
        return $this->_operation("campaigns/{$campaignId}", null, "DELETE");
    }

    /**
     * Delete Campaign (Sponsored Product V3)
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function deleteCampaign($data, $type = null)
    {
        return $this->_operation("campaigns/delete", $data, "POST", $type);
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listCampaigns($data = null)
    {
        return $this->_operation("campaigns/list", $data, 'POST', 'create_campaign');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listSbCampaigns($data = null)
    {
        return $this->_operation("sb/v4/campaigns/list", $data, 'POST', 'create_sb_campaign');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listDisplayCampaigns($data = null)
    {
        return $this->_operation("sd/campaigns", $data, 'GET');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function updateDisplayCampaigns($data = null, $type = null)
    {
        return $this->_operation("sd/campaigns", $data, 'PUT', $type);
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function createBrandCampaigns($data, $type = null)
    {
        return $this->_operation("sb/v4/campaigns", $data, "POST", $type);
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function updateBrandCampaigns($data, $type = null)
    {
        return $this->_operation("sb/v4/campaigns", $data, "PUT", $type);
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listCampaignsEx($data = null)
    {
        return $this->_operation("campaigns/extended", $data);
    }

    /**
     * @param $adGroupId
     * @return array
     * @throws \Exception
     */
    public function getAdGroup($adGroupId)
    {
        return $this->_operation("adGroups/{$adGroupId}");
    }

    /**
     * @param $adGroupId
     * @return array
     * @throws \Exception
     */
    public function getAdGroupEx($adGroupId)
    {
        return $this->_operation("adGroups/extended/{$adGroupId}");
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function createAdGroups($data, $type = null)
    {
        return $this->_operation("adGroups", $data, "POST", $type);
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function createBrandAdGroups($data, $type = null)
    {
        return $this->_operation("sb/v4/adGroups", $data, "POST", $type);
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function updateAdGroups($data, $type = null)
    {
        return $this->_operation("adGroups", $data, "PUT", $type);
    }

    /**
     * @param $adGroupId
     * @return array
     * @throws \Exception
     */
    public function archiveAdGroup($adGroupId)
    {
        return $this->_operation("adGroups/{$adGroupId}", null, "DELETE");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listAdGroups($data = null)
    {
        return $this->_operation("adGroups/list", $data, 'POST', 'create_ad_group');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listBrandAdGroups($data = null)
    {
        return $this->_operation("sb/v4/adGroups/list", $data, 'POST', 'create_brand_ad_group');
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function updateBrandAdGroups($data, $type = null)
    {
        return $this->_operation("sb/v4/adGroups", $data, "PUT", 'create_brand_ad_group');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listDisplayAdGroups($data = null)
    {
        return $this->_operation("sd/adGroups", $data, 'GET');
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function updateDisplayAdGroups($data, $type = null)
    {
        return $this->_operation("sd/adGroups", $data, "PUT");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listAdGroupsEx($data = null)
    {
        return $this->_operation("adGroups/extended", $data);
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getBiddableKeyword($keywordId)
    {
        return $this->_operation("keywords/{$keywordId}");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getBiddableKeywordEx($keywordId)
    {
        return $this->_operation("keywords/extended/{$keywordId}");
    }

    /**
     * Create Keyword for Targeting (Currently for SP V3)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createBiddableKeywords($data)
    {
        return $this->_operation("keywords", $data, "POST", 'create_keyword');
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateBiddableKeywords($data)
    {
        return $this->_operation("keywords", $data, "PUT", 'create_keyword');
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function archiveBiddableKeyword($keywordId)
    {
        return $this->_operation("keywords/{$keywordId}", null, "DELETE");
    }

    /**
     * delete keywords
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function deleteBiddableKeywords($data = null)
    {
        return $this->_operation("keywords/delete", $data, 'POST', 'create_keyword');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listBiddableKeywords($data = null)
    {
        return $this->_operation("keywords/list", $data, 'POST', 'create_keyword');
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listBiddableBrandKeywords($data = null)
    {
        return $this->_operation("sb/keywords", $data, 'GET', 'get_brand_keyword');
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateBiddableBrandKeywords($data)
    {
        return $this->_operation("sb/keywords", $data, "PUT");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listBiddableKeywordsEx($data = null)
    {
        return $this->_operation("keywords/extended", $data);
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getNegativeKeyword($keywordId)
    {
        return $this->_operation("negativeKeywords/{$keywordId}");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getNegativeKeywordEx($keywordId)
    {
        return $this->_operation("negativeKeywords/extended/{$keywordId}");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createNegativeKeywords($data)
    {
        return $this->_operation("negativeKeywords", $data, "POST", 'sp_negative_keywords');
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateNegativeKeywords($data)
    {
        return $this->_operation("negativeKeywords", $data, "PUT");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function archiveNegativeKeyword($keywordId)
    {
        return $this->_operation("negativeKeywords/{$keywordId}", null, "DELETE");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listNegativeKeywords($data = null)
    {
        return $this->_operation("negativeKeywords", $data);
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listNegativeKeywordsEx($data = null)
    {
        return $this->_operation("negativeKeywords/extended", $data);
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getCampaignNegativeKeyword($keywordId)
    {
        return $this->_operation("campaignNegativeKeywords/{$keywordId}");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getCampaignNegativeKeywordEx($keywordId)
    {
        return $this->_operation("campaignNegativeKeywords/extended/{$keywordId}");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createCampaignNegativeKeywords($data)
    {
        return $this->_operation("campaignNegativeKeywords", $data, "POST");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateCampaignNegativeKeywords($data)
    {
        return $this->_operation("campaignNegativeKeywords", $data, "PUT");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function removeCampaignNegativeKeyword($keywordId)
    {
        return $this->_operation("campaignNegativeKeywords/{$keywordId}", null, "DELETE");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listCampaignNegativeKeywords($data = null)
    {
        return $this->_operation("campaignNegativeKeywords", $data);
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listCampaignNegativeKeywordsEx($data = null)
    {
        return $this->_operation("campaignNegativeKeywords/extended", $data);
    }

    /**
     * create negative targets
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createNegativeTargets($data)
    {
        return $this->_operation("negativeTargets", $data, "POST", 'sp_negative_targeting');
    }

    /**
     * delete negative targets
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function deleteNegativeTargets($data)
    {
        return $this->_operation("negativeTargets/delete", $data, "POST", 'sp_negative_targeting');
    }

    /**
     * delete targets
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function deleteTargets($data)
    {
        return $this->_operation("targets/delete", $data, "POST", 'targets_list');
    }

    /**
     * @param $productAdId
     * @return array
     * @throws \Exception
     */
    public function getProductAd($productAdId)
    {
        return $this->_operation("productAds/{$productAdId}");
    }

    /**
     * @param $productAdId
     * @return array
     * @throws \Exception
     */
    public function getProductAdEx($productAdId)
    {
        return $this->_operation("productAds/extended/{$productAdId}");
    }

    /**
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function createProductAds($data, $type = null)
    {
        return $this->_operation("productAds", $data, "POST", $type);
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateProductAds($data)
    {
        return $this->_operation("productAds", $data, "PUT");
    }

    /**
     * @param $productAdId
     * @return array
     * @throws \Exception
     */
    public function archiveProductAd($productAdId)
    {
        return $this->_operation("productAds/{$productAdId}", null, "DELETE");
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listProductAds($data = null)
    {
        return $this->_operation("productAds", $data);
    }

    /**
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function listProductAdsEx($data = null)
    {
        return $this->_operation("productAds/extended", $data);
    }

    /**
     * @param $adGroupId
     * @return array
     * @throws \Exception
     */
    public function getAdGroupBidRecommendations($adGroupId)
    {
        return $this->_operation("adGroups/{$adGroupId}/bidRecommendations");
    }

    /**
     * @param $keywordId
     * @return array
     * @throws \Exception
     */
    public function getKeywordBidRecommendations($keywordId)
    {
        return $this->_operation("keywords/{$keywordId}/bidRecommendations");
    }

    /**
     * @param $adGroupId
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function bulkGetKeywordBidRecommendations($adGroupId, $data)
    {
        $data = [
            "adGroupId" => $adGroupId,
            "keywords" => $data
        ];
        return $this->_operation("keywords/bidRecommendations", $data, "POST");
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getAdGroupKeywordSuggestions($data)
    {
        $adGroupId = $data["adGroupId"];
        unset($data["adGroupId"]);
        return $this->_operation("adGroups/{$adGroupId}/suggested/keywords", $data);
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getAdGroupKeywordSuggestionsEx($data)
    {
        $adGroupId = $data["adGroupId"];
        unset($data["adGroupId"]);
        return $this->_operation("adGroups/{$adGroupId}/suggested/keywords/extended", $data);
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getAsinKeywordSuggestions($data)
    {
        $asin = $data["asin"];
        unset($data["asin"]);
        return $this->_operation("asins/{$asin}/suggested/keywords", $data);
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function bulkGetAsinKeywordSuggestions($data)
    {
        return $this->_operation("asins/suggested/keywords", $data, "POST");
    }

    /**
     * @param $recordType
     * @param null $data
     * @return array
     * @throws \Exception
     */
    public function requestSnapshot($recordType, $data = null)
    {
        return $this->_operation("{$recordType}/snapshot", $data, "POST");
    }

    /**
     * @param $snapshotId
     * @return array
     * @throws \Exception
     */
    public function getSnapshot($snapshotId)
    {
        $req = $this->_operation("snapshots/{$snapshotId}");
        if ($req["success"]) {
            $json = Json::decode($req["response"], true);
            if ($json["status"] == "SUCCESS") {
                return $this->_download($json["location"]);
            }
        }
        return $req;
    }

    /**
     * @param $recordType
     * @param null $data
     * @param null $type report type e.g. "v3" or null
     * @return array
     * @throws \Exception
     */
    public function requestReport($recordType, $data = null, $type = null)
    {
        if ($type) {
            return $this->_v3Operation("{$recordType}/reports", $data, "POST", $type);
        } else {
            return $this->_operation("{$recordType}/report", $data, "POST", $type);
        }
    }

    /**
     * request campaign list export
     * @param $data
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function requestCampaignExport($data, $type = null)
    {
        return $this->_operation("campaigns/export", $data, "POST", $type);
    }

    /**
     * Gets the status of a requested export and a link to download the export
     * @param $exportId
     * @param array $params
     * @param null $type
     * @return array
     * @throws \Exception
     */
    public function getExport($exportId, $params = [], $type = null)
    {
        return $this->_operation("exports/{$exportId}", $params, "GET", $type);
    }

    /**
     * @param $reportId
     * @return array
     * @throws \Exception
     */
    public function getReport($reportId)
    {
        $req = $this->_operation("reports/{$reportId}");
        if ($req["success"]) {
            $json = Json::decode($req["response"], true);
            if ($json["status"] == "SUCCESS") {
                return $this->_download($json["location"]);
            }
        }
        return $req;
    }

    public function getDspReport($advertiserAccountId, $reportId)
    {
        $req = $this->_dspOperation("accounts/{$advertiserAccountId}/dsp/reports/{$reportId}");
        if ($req["success"]) {
            $json = Json::decode($req["response"], true);
            if ($json["status"] == "SUCCESS") {
                return $json;
                //return $this->_download($json["location"]);
            }
        }
        return $req;
    }

    public function getV3Report($reportId)
    {
        $req = $this->_v3Operation("reporting/reports/{$reportId}");
        if ($req["success"]) {
            $json = Json::decode($req["response"], true);
            // print_r($json["url"]);exit;
            if ($json["status"] == "COMPLETED") {
                //return $json;
                return $this->_download($json["url"],true);
            }
        }
        return $req;
    }

    /**
     * @param $location
     * @param bool $gunzip
     * @return array
     */
    private function _download($location, $gunzip = false)
    {
        $headers = array();

        if (!$gunzip) {
            /* only send authorization header when not downloading actual file */
            array_push($headers, "Authorization: bearer {$this->config["accessToken"]}");
        }

        if (!is_null($this->profileId)) {
            array_push($headers, "Amazon-Advertising-API-Scope: {$this->profileId}");
        }

        $request = new CurlRequest();
        $request->setOption(CURLOPT_URL, $location);
        $request->setOption(CURLOPT_HTTPHEADER, $headers);
        $request->setOption(CURLOPT_USERAGENT, $this->userAgent);

        if ($gunzip) {
            $response = $this->_executeRequest($request);
            $response["response"] = gzdecode($response["response"]);
            return $response;
        }

        return $this->_executeRequest($request);
    }

    /**
     * @param $interface
     * @param array $params
     * @param string $method
     * @param string|null $type Report type
     * @return array
     * @throws \Exception
     */
    private function _operation($interface, $params = [], $method = "GET", $type = null)
    {
        $headers = array(
            "Authorization: bearer {$this->config["accessToken"]}",
            "Amazon-Advertising-API-ClientId: {$this->config["clientId"]}",
            "User-Agent: {$this->userAgent}"
        );

        if (!is_null($this->profileId)) {
            array_push($headers, "Amazon-Advertising-API-Scope: {$this->profileId}");
        }

        if ($type) {
            if($type == "sp_keyword_suggestion") {
                array_push($headers, "Content-Type: application/vnd.spkeywordsrecommendation.v5+json");
            } elseif ($type == "sp_theme_bases_bid_suggestion") {
                array_push($headers, "Content-Type: application/vnd.spthemebasedbidrecommendation.v3+json");
            } elseif ($type == "sp_product_suggestion") {
                array_push($headers, "Accept: application/vnd.spproductrecommendationresponse.asins.v3+json");
                array_push($headers, "Content-Type: application/vnd.spproductrecommendation.v3+json");
            } elseif ($type == "sp_category_suggestion") {
                array_push($headers, "Accept: application/vnd.spproducttargetingresponse.v5+json");
                array_push($headers, "Content-Type: application/vnd.spproducttargeting.v3+json");
            } elseif ($type == "sp_targeting_bid_suggestion") {
                array_push($headers, "Content-Type: application/json");
            } elseif ($type == "sp_negative_targeting") {
                array_push($headers, "Accept: application/vnd.spNegativeTargetingClause.v3+json");
                array_push($headers, "Content-Type: application/vnd.spNegativeTargetingClause.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif ($type == "sp_negative_keywords") {
                array_push($headers, "Accept: application/vnd.spNegativeKeyword.v3+json");
                array_push($headers, "Content-Type: application/vnd.spNegativeKeyword.v3+json");
            } elseif ($type == "budget_recommended_events") {
                array_push($headers, "Prefer: return=representation");
            } elseif (($type == "create_campaign") || ($type == "update_campaign")) {
                array_push($headers, "Accept: application/vnd.spCampaign.v3+json");
                array_push($headers, "Content-Type: application/vnd.spCampaign.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif ($type == "delete_campaign") {
                array_push($headers, "Accept: application/vnd.spCampaign.v3+json");
                array_push($headers, "Content-Type: application/vnd.spCampaign.v3+json");
            } elseif ($type == "create_ad_group" || $type == "ad_group_list") {
                array_push($headers, "Accept: application/vnd.spAdGroup.v3+json");
                array_push($headers, "Content-Type: application/vnd.spAdGroup.v3+json");
            } elseif ($type == "create_product_ad") {
                array_push($headers, "Accept: application/vnd.spProductAd.v3+json");
                array_push($headers, "Content-Type: application/vnd.spProductAd.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif (($type == "targets_list") || ($type == "update_targets") || ($type == "create_targets")) {
                array_push($headers, "Accept: application/vnd.spTargetingClause.v3+json");
                array_push($headers, "Content-Type: application/vnd.spTargetingClause.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif ($type == "create_keyword") {
                array_push($headers, "Accept: application/vnd.spKeyword.v3+json");
                array_push($headers, "Content-Type: application/vnd.spKeyword.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif ($type == "request_campaigns_export") {
                array_push($headers, "Accept: application/vnd.campaignsexport.v1+json");
                array_push($headers, "Content-Type: application/vnd.campaignsexport.v1+json");
            } elseif ($type == "dsp_reports") {
                if ($method == 'GET') {
                    array_push($headers, "Accept: application/vnd.getasyncreportresponse.v3+json");
                } else {
                    array_push($headers, "Accept: application/vnd.createasyncreportrequest.v3+json");
                }
            } elseif ($type == "sp_negative_target_brand_search") {
                array_push($headers, "Accept: application/vnd.spproducttargetingresponse.v3+json");
                array_push($headers, "Content-Type: application/vnd.spproducttargeting.v3+json");
            } elseif ($type == "create_portfolios") {
                array_push($headers, "Accept: application/vnd.spPortfolio.v3+json");
                array_push($headers, "Content-Type: application/vnd.spPortfolio.v3+json");
                array_push($headers, "Prefer: return=representation");
            } elseif ($type == "create_sb_campaign") {
                array_push($headers, "Accept: application/vnd.sbcampaignresource.v4+json");
                array_push($headers, "Content-Type: application/vnd.sbcampaignresource.v4+json");
            } elseif ($type == "create_brand_ad_group") {
                array_push($headers, "Accept: application/vnd.sbadgroupresource.v4+json");
                array_push($headers, "Content-Type: application/vnd.sbadgroupresource.v4+json");
            }
        } else {
            array_push($headers, "Content-Type: application/json");
        }

        $request = new CurlRequest();
        $url = "{$this->endpoint}/{$interface}";
        $this->requestId = null;
        $data = "";

        switch (strtolower($method)) {
            case "get":
                if (!empty($params)) {
                    $url .= "?";
                    foreach ($params as $k => $v) {
                        $url .= "{$k}=" . rawurlencode($v) . "&";
                    }
                    $url = rtrim($url, "&");
                }
                break;
            case "put":
            case "post":
            case "delete":
                if (!empty($params)) {
                    $data = json_encode($params);
                    $request->setOption(CURLOPT_POST, true);
                    $request->setOption(CURLOPT_POSTFIELDS, $data);
                }
                break;
            default:
                $this->_logAndThrow("Unknown verb {$method}.");
        }

        $request->setOption(CURLOPT_URL, $url);
        $request->setOption(CURLOPT_HTTPHEADER, $headers);
        $request->setOption(CURLOPT_USERAGENT, $this->userAgent);
        $request->setOption(CURLOPT_CUSTOMREQUEST, strtoupper($method));
        return $this->_executeRequest($request);
    }

    private function _v3Operation($interface, $params = [], $method = "GET", $type = null)
    {
        // set DSP report end point
        $this->_setV3Endpoints();

        $headers = array(
            "Authorization: bearer {$this->config["accessToken"]}",
            // "Content-Type: application/json",  // include if needed
            "Amazon-Advertising-API-ClientId: {$this->config["clientId"]}",
            "User-Agent: {$this->userAgent}"
        );
        if (!is_null($this->profileId)) {
            array_push($headers, "Amazon-Advertising-API-Scope: {$this->profileId}");
        }

        if ($type) {
            switch ($type) {
                case "sp_keyword_suggestion":
                    array_push($headers, "Content-Type: application/vnd.spkeywordsrecommendation.v5+json");
                    break;
                case "sp_product_suggestion":
                    array_push($headers, "Content-Type: application/vnd.spproductrecommendation.asin.v3+json");
                    break;
            }
        } else {
            array_push($headers, "Content-Type: application/json");
            if ($method == 'GET') {
                array_push($headers, "Accept: application/vnd.getasyncreportresponse.v3+json");
            } else {
                array_push($headers, "Accept: application/vnd.createasyncreportrequest.v3+json");
            }
        }

        $request = new CurlRequest();
        $url = "{$this->endpoint}/{$interface}";

        $this->requestId = null;
        $data = "";

        switch (strtolower($method)) {
            case "get":
                if (!empty($params)) {
                    $url .= "?";
                    foreach ($params as $k => $v) {
                        $url .= "{$k}=" . rawurlencode($v) . "&";
                    }
                    $url = rtrim($url, "&");
                }
                break;
            case "put":
            case "post":
            case "delete":
                if (!empty($params)) {
                    $data = json_encode($params);
                    $request->setOption(CURLOPT_POST, true);
                    $request->setOption(CURLOPT_POSTFIELDS, $data);
                }
                break;
            default:
                $this->_logAndThrow("Unknown verb {$method}.");
        }

        $request->setOption(CURLOPT_URL, $url);
        $request->setOption(CURLOPT_HTTPHEADER, $headers);
        $request->setOption(CURLOPT_USERAGENT, $this->userAgent);
        $request->setOption(CURLOPT_CUSTOMREQUEST, strtoupper($method));

        return $this->_executeRequest($request);
    }

    /**
     * @param $request
     * @return array
     */
    protected function _executeRequest($request)
    {
        $response = $request->execute();
        $this->requestId = $request->requestId;
        $response_info = $request->getInfo();
        $request->close();

        if ($response_info["http_code"] == 307) {
            /* application/octet-stream */
            return $this->_download($response_info["redirect_url"], true);
        }

        if (!preg_match("/^(2|3)\d{2}$/", $response_info["http_code"])) {
            $requestId = 0;
            $json = Json::decode($response, true);
            if (!is_null($json)) {
                if (array_key_exists("requestId", $json)) {
                    $requestId = Json::decode($response, true)["requestId"];
                }
            }
            return [
                "success" => false,
                "code" => $response_info["http_code"],
                "response" => $response,
                "requestId" => $requestId
            ];
        } else {
            return [
                "success" => true,
                "code" => $response_info["http_code"],
                "response" => $response,
                "requestId" => $this->requestId
            ];
        }
    }

    /**
     * @param $config
     * @return bool
     * @throws \Exception
     */
    private function _validateConfig($config)
    {
        if (is_null($config)) {
            $this->_logAndThrow("'config' cannot be null.");
        }

        foreach ($config as $k => $v) {
            if (array_key_exists($k, $this->config)) {
                $this->config[$k] = $v;
            } else {
                $this->_logAndThrow("Unknown parameter '{$k}' in config.");
            }
        }
        return true;
    }

    /**
     * @return bool
     * @throws \Exception
     */
    private function _validateConfigParameters()
    {
        foreach ($this->config as $k => $v) {
            if (is_null($v) && $k !== "accessToken" && $k !== "refreshToken") {
                $this->_logAndThrow("Missing required parameter '{$k}'.");
            }
            switch ($k) {
                case "clientId":
                    if (!preg_match("/^amzn1\.application-oa2-client\.[a-z0-9]{32}$/i", $v)) {
                        $this->_logAndThrow("Invalid parameter value for clientId.");
                    }
                    break;
                case "clientSecret":
                    if (!preg_match("/^amzn1\.oa2-cs.v1\.[a-z0-9]{64}$/i", $v) && (!preg_match("/^[a-z0-9]{64}$/i", $v))) {
                        $this->_logAndThrow("Invalid parameter value for clientSecret.");
                    }
                    break;
                case "accessToken":
                    if (!is_null($v)) {
                        if (!preg_match("/^Atza(\||%7C|%7c).*$/", $v)) {
                            $this->_logAndThrow("Invalid parameter value for accessToken.");
                        }
                    }
                    break;
                case "refreshToken":
                    if (!is_null($v)) {
                        if (!preg_match("/^Atzr(\||%7C|%7c).*$/", $v)) {
                            $this->_logAndThrow("Invalid parameter value for refreshToken.");
                        }
                    }
                    break;
                case "apiType":
                    if(!empty($v) && !in_array($v, $this->v2ApiTypes)) {
                        $this->_logAndThrow("Must be provide '{$k}' value or provide valid option value");
                    }
                    break;
                case "sandbox":
                    if (!is_bool($v)) {
                        $this->_logAndThrow("Invalid parameter value for sandbox.");
                    }
                    break;
            }
        }
        return true;
    }

    /**
     * @return bool
     * @throws \Exception
     */
    private function _setEndpoints()
    {
        /* check if region exists and set api/token endpoints */
        if (array_key_exists(strtolower($this->config["region"]), $this->endpoints)) {
            $region_code = strtolower($this->config["region"]);
            if ($this->config["sandbox"]) {
                //$this->endpoint = "https://{$this->endpoints[$region_code]["sandbox"]}/{$this->apiVersion}";
                $this->endpoint = "https://{$this->endpoints[$region_code]["sandbox"]}";
                $this->endpoint .= ($this->apiVersion)?"/{$this->apiVersion}" : "";
                $this->endpoint .= ($this->apiType)?"/{$this->apiType}" : "";
            } else {
                //$this->endpoint = "https://{$this->endpoints[$region_code]["prod"]}/{$this->apiVersion}";
                $this->endpoint = "https://{$this->endpoints[$region_code]["prod"]}";
                $this->endpoint .= ($this->apiVersion)?"/{$this->apiVersion}" : "";
                $this->endpoint .= ($this->apiType)?"/{$this->apiType}" : "";
            }
            $this->tokenUrl = $this->endpoints[$region_code]["tokenUrl"];
        } else {
            $this->_logAndThrow("Invalid region.");
        }
        return true;
    }

    private function _setV3Endpoints()
    {
        /* check if region exists and set api/token endpoints */
        if (array_key_exists(strtolower($this->config["region"]), $this->endpoints)) {
            $region_code = strtolower($this->config["region"]);
            if ($this->config["sandbox"]) {
                $this->endpoint = "https://{$this->endpoints[$region_code]["sandbox"]}";
            } else {
                $this->endpoint = "https://{$this->endpoints[$region_code]["prod"]}";
            }
            $this->tokenUrl = $this->endpoints[$region_code]["tokenUrl"];
        } else {
            $this->_logAndThrow("Invalid region.");
        }
        return true;
    }

    /**
     * @param $message
     * @throws \Exception
     */
    private function _logAndThrow($message)
    {
        error_log($message, 0);
        $this->logHelperObj->systemLog($message, 3);
        throw new \Exception($message);
    }

    /*** New Functions for Amazon Advertising API @author GAMITG ***/

    /**
     * List portfolios
     * @param $params
     * @return array
     * @throws \Exception
     */
    public function listPortfolios($params = [])
    {
        return $this->_operation("portfolios", $params);
    }

    /**
     * List portfolios
     * @param $params
     * @return array
     * @throws \Exception
     */
    public function listPortfoliosV3($params = [], $type = null)
    {
        return $this->_operation("portfolios/list", $params, 'POST', $type);
    }

    /**
     * Create portfolios
     * @param $params
     * @return array
     * @throws \Exception
     */
    public function createPortfolios($data, $type = null)
    {
        return $this->_operation("portfolios", $data, 'POST', $type);
    }

    /**
     * Update portfolios
     * @param $params
     * @return array
     * @throws \Exception
     */
    public function updatePortfolios($data, $type = null)
    {
        return $this->_operation("portfolios", $data, 'PUT', $type);
    }

    /**
     * Get Theme based Bid suggestions
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getThemeBasedBidSuggestions($data)
    {
        return $this->_operation("targets/bid/recommendations", $data, 'POST', 'sp_theme_bases_bid_suggestion');
    }

    /**
     * Get targeting bid suggestions (v2)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getTargetingBidSuggestions($data)
    {
        return $this->_operation("targets/bidRecommendations", $data, 'POST', 'sp_targeting_bid_suggestion');
    }

    /**
     * Get Product targeting Bid suggestions
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getProductTargetBidSuggestions($data)
    {
        return $this->_operation("targets/products/recommendations", $data, 'POST', 'sp_product_suggestion');
    }

    /**
     * Get category targeting suggestions
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getCategoryTargetBidSuggestions($data)
    {
        return $this->_operation("targets/categories/recommendations", $data, 'POST', 'sp_category_suggestion');
    }

    /**
     * Get Keyword Recommendation for existing adGroup or new adGroup (SP)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getSpKeywordSuggestions($data)
    {
        return $this->_operation("targets/keywords/recommendations", $data, 'POST', 'sp_keyword_suggestion');
    }

    /**
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getBudgetRecommendedEvents($data)
    {
        return $this->_operation("campaigns/budgetRules/recommendations", $data, 'POST', 'budget_recommended_events');
    }

    /**
     * List Targets (Currently for SP V3)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function listTargets($data)
    {
        return $this->_operation("targets/list", $data, 'POST', 'targets_list');
    }

    /**
     * Create Targets (Currently for SP V3)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createTargets($data)
    {
        return $this->_operation("targets", $data, 'POST', 'create_targets');
    }

    /**
     * Update Targets (Currently for SP V3)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function updateTargets($data)
    {
        return $this->_operation("targets", $data, 'PUT', 'update_targets');
    }

    /**
     * Get Brands
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getBrands($data)
    {
        return $this->_operation("brands", $data, 'GET');
    }

    /**
     * Create Stores Assets
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function createStoresAssets($data)
    {
        return $this->_operation("stores/assets", $data, 'POST', 'create_stores_assets');
    }

    /**
     * Get AdGroup List
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getAdGroupList($data)
    {
        return $this->_operation("adGroups/list", $data, 'POST', 'ad_group_list');
    }

    /**
     * Get negative targeting brand suggestions
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getNegativeTargetBrandSuggestions($data)
    {
        return $this->_operation("negativeTargets/brands/recommendations", $data, 'GET', 'negative_target_brands');
    }

    /**
     * Get negative targeting brand search
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getNegativeTargetBrandSearch($data)
    {
        return $this->_operation("negativeTargets/brands/search", $data, 'POST', 'sp_negative_target_brand_search');
    }

    /**
     * Get targeting categories list
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getTargetingCategoriesList($data)
    {
        return $this->_operation("targets/categories", $data, 'GET', 'sp_negative_target_brand_search');
    }

    /**
     * Get targeting bid suggestions (v2)
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getBrandTargetingList($data)
    {
        return $this->_operation("sb/targets/list", $data, 'POST');
    }

    /**
     * Get display targeting
     * @param $data
     * @return array
     * @throws \Exception
     */
    public function getDisplayTargetingList($data)
    {
        return $this->_operation("sd/targets", $data, 'GET');
    }

}
