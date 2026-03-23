<?php
namespace app\modules\advertising\components\amazonAdvertisingApi;

use app\modules\advertising\components\amazonAdvertising\Client;
use app\components\LogHelper;
use Yii;
use yii\base\Component;
use app\models\User;
use yii\helpers\Json;

class AmazonAdvertisingService extends Component
{
    public $logHelperObj;

    protected $authTokenUrl = 'https://api.amazon.com/auth/o2/token';

    protected $profileUrl = 'https://advertising-api.amazon.com/v1/profiles';

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        parent::__construct($config);
    }

    /**
     *
     * @param $authCode
     * @param $returnUrl
     * @param $clientId
     * @param $clientSecret
     * @return mixed|string
     */
    public function getAuthorizationToken($authCode, $returnUrl, $clientId, $clientSecret)
    {
        try {
            $url = $this->authTokenUrl;
            $data = [
                'grant_type' => 'authorization_code',
                'code' => $authCode,
                'redirect_uri' => $returnUrl,
                'client_id' => $clientId,
                'client_secret' => $clientSecret
            ];

            $ch = curl_init();
            curl_setopt($ch, CURLOPT_URL, $url);
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
            curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($data));
            curl_setopt($ch, CURLOPT_POST, 1);

            $headers = [];
            $headers[] = 'Content-Type: application/x-www-form-urlencoded;charset=UTF-8';
            curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

            $response = curl_exec($ch);
            $response = Json::decode($response);

            if (curl_errno($ch)) {
                echo 'Error:' . curl_error($ch);
            }
            curl_close ($ch);

        } catch (\Exception $e) {
            $response = $e->getMessage();
        }
        return $response;
    }

    /**
     * @param $refreshToken
     * @param $returnUrl
     * @param $clientId
     * @param $clientSecret
     * @return mixed|string
     */
    public function getRefreshAuthorizationToken($refreshToken, $clientId, $clientSecret)
    {
        try {
            $url = $this->authTokenUrl;

            $data = [
                'grant_type' => 'refresh_token',
                'client_id' => $clientId,
                'refresh_token' => $refreshToken,
                'client_secret' => $clientSecret
            ];

            $ch = curl_init();
            curl_setopt($ch, CURLOPT_URL, $url);
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
            curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($data));
            curl_setopt($ch, CURLOPT_POST, 1);

            $headers = [];
            $headers[] = 'Content-Type: application/x-www-form-urlencoded;charset=UTF-8';
            curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

            $response = curl_exec($ch);
            $response = Json::decode($response);

            if (curl_errno($ch)) {
                echo 'Error:' . curl_error($ch);
            }
            curl_close ($ch);

        } catch (\Exception $e) {
            $response = $e->getMessage();
        }
        return $response;
    }

    public function getAdvertisingProfiles($clientId, $accessToken)
    {
        try {
            $url = $this->profileUrl;

            $ch = curl_init();
            curl_setopt($ch, CURLOPT_URL, $url);
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, 1);
            curl_setopt($ch, CURLOPT_POST, 0);

            $headers = array();
            $headers[] = 'Authorization: Bearer '.$accessToken;
            $headers[] = 'Amazon-Advertising-API-ClientId: '.$clientId;
            $headers[] = 'Content-Type: application/json';
            curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

            $response = curl_exec($ch);
            $response = Json::decode($response);

            if (curl_errno($ch)) {
                echo 'Error:' . curl_error($ch);
            }
            curl_close ($ch);

        } catch (\Exception $e) {
            $response = $e->getMessage();
        }

        return $response;
    }

    /**
     * Store Advertising Response
     * @param $userModel User
     * @param $advertisingResponse
     * @return bool
     * @throws \yii\db\Exception
     */
    public function storeAdvertisingCredentials($userModel, $advertisingResponse)
    {
        try {
            $advertisingResponseArray = Json::decode($advertisingResponse);
            if(isset($advertisingResponseArray['access_token'])) {
                $expiryTime = (time() + 3600);
                $adModel = UserAdvertisingCredentials::findOne(['uac_client_id' => $userModel->amazon_advertising_client_id]);
                if(!$adModel) {
                    $adModel = new UserAdvertisingCredentials();
                }
                $adModel->uac_client_id = $userModel->amazon_advertising_client_id;
                $adModel->uac_client_secret = $userModel->amazon_advertising_client_secret;
                $adModel->uac_return_url = $userModel->amazon_advertising_return_url;
                $adModel->uac_advertising_response = $advertisingResponse;
                $adModel->uac_access_token = $advertisingResponseArray['access_token'];
                $adModel->uac_refresh_token = $advertisingResponseArray['refresh_token'];
                $adModel->uac_token_type = $advertisingResponseArray['token_type'];
                $adModel->uac_access_token_exprity =  $expiryTime; //$advertisingResponseArray['expires_in'];
                $adModel->uac_user_id = Yii::$app->user->id;
                $adModel->uac_marketplace_id = $userModel->amazon_advertising_marketplace_id;
                $this->storeAdvertisingProfileData($adModel); // Store advertising profile data
                if($adModel->save(false)) {
                    return true;
                }
            }
            return false;
        } catch (\Exception $e) {
            $this->logHelperObj->systemLog('Something went wrong while storing advertising credentials data', 5, null, $e);
            return false;
        }
    }

    /**
     * @param $advertisingModel UserAdvertisingCredentials
     * @return bool
     * @throws \yii\db\Exception
     */
    public function storeAdvertisingProfileData($advertisingModel)
    {
        try {
            $clientId = $advertisingModel->uac_client_id;
            $clientSecret = $advertisingModel->uac_client_secret;
            $accessToken = $this->getAccessToken($advertisingModel->uac_user_id, $clientId, $clientSecret);
            $advertisingProfileData = $this->getAdvertisingProfiles($clientId, $accessToken);
            if($advertisingProfileData) {
                foreach ($advertisingProfileData as $ap) {
                    print_r($ap);
                    if(isset($ap['profileId'])) {
                        $marketplaceId = (isset($ap['accountInfo']['marketplaceStringId'])) ? $ap['accountInfo']['marketplaceStringId'] : null;
                        $sellerId = (isset($ap['accountInfo']['sellerStringId'])) ? $ap['accountInfo']['sellerStringId'] : null;
                        if(($marketplaceId == $advertisingModel->uac_marketplace_id)) { // && ($sellerId == $advertisingModel->uac_seller_id)
                            $advertisingModel->uac_profile_id = $ap['profileId'];
                            $advertisingModel->uac_country_code = $ap['countryCode'];
                            $advertisingModel->uac_currency_code = $ap['currencyCode'];
                            $advertisingModel->uac_daily_budget = $ap['dailyBudget'];
                            $advertisingModel->uac_time_zone = $ap['timezone'];
                            $advertisingModel->save(false);
                        }
                    }
                }
            }
            return true;
        } catch (\Exception $e) {
            $this->logHelperObj->systemLog('Something went wrong while storing advertising profile data', 5, null, $e);
            return false;
        }
    }

    /**
     * Get amazon adverting access token for user
     * @param $userId
     * @param $clientId
     * @param $clientSecret
     * @return bool|mixed|null|string
     */
    public function getAccessToken($dbConnection, $credential)
    {
        try {
            $accessToken = null;


            if($credential) {
                $credentialDetails = json_decode($credential['credential_details'], 1);
                $clientId = $credentialDetails['client_id'];
                $clientSecret = $credentialDetails['client_secret'];
                $refreshToken = $credentialDetails['refresh_token'];
                $credentialId = $credential['id'];
                if($credentialDetails['access_token_expiry'] < time()) {
                    $accessTokenData = $this->getRefreshAuthorizationToken($refreshToken, $clientId, $clientSecret);
                    if($accessTokenData && is_array($accessTokenData)) {
                        $accessToken = $accessTokenData['access_token'];
                        $expiryTime = (time() + 3600);
                        $credentialDetails['access_token'] =$accessToken;
                        $credentialDetails['access_token_expiry'] =$expiryTime;
                        $updateCredentials = json_encode($credentialDetails);
                        $dbConnection->createCommand()->update('user_credentials', ['credential_details' => $updateCredentials], ['id' => $credentialId])->execute();

                    }
                } else {
                    $accessToken = $credentialDetails['access_token'];
                }
                return $accessToken;
            }
            return false;
        } catch (\Exception $e) {
            return $e->getMessage();
        }
    }

    /**
     * Following country codes are available for testing : US, CA, UK, DE, FR, ES, IT, IN, CN, JP
     * @param $advertisingClient Client
     * @return mixed|string
     */
    public function registerSandBoxEnv($advertisingClient)
    {
        try {
            $response = $advertisingClient->registerProfile([
                "countryCode" => "US"
            ]);

        } catch (\Exception $e) {
            $response = $e->getMessage();
        }

        return $response;
    }

    /**
     * Request Amazon Advertising Report
     * @param $advertisingClient Client
     * @param $reportDate
     * @param $metrics
     * @param $recordType
     * @param null $campaignType
     * @param null $creativeType for sponsored brands video report
     * @return mixed|string
     * @throws \yii\db\Exception
     */
    public function requestReport($advertisingClient, $reportDate, $metrics, $recordType, $campaignType=null, $creativeType=null)
    {
        try {
            if($campaignType) {
                $data = [
                    "reportDate" => $reportDate,
                    "campaignType" => $campaignType,
                    "metrics" => $metrics
                ];
            } elseif ($creativeType && $creativeType == 'video') {
                $data = [
                    "reportDate" => $reportDate,
                    "metrics" => $metrics,
                    "creativeType" => $creativeType
                ];
            } else {
                $data = [
                    "reportDate" => $reportDate,
                    "metrics" => $metrics
                ];
            }

            $response = $advertisingClient->requestReport(
                $recordType,
                $data
            );
        } catch (\Exception $e) {
            $response = $e->getMessage();
            $this->logHelperObj->systemLog('Something went wrong while requesting advertising report. Error: '.$response, 5, null, $e);
        }
        return $response;
    }

    /**
     * Request sponsored display report
     * @param Client $advertisingClient
     * @param $reportDate
     * @param $metrics
     * @param $recordType
     * @param string $tactic
     * @return string
     * @throws \yii\db\Exception
     */
    public function requestDisplayReport($advertisingClient, $reportDate, $metrics, $recordType, $tactic = "T00020")
    {
        try {
            $data = [
                "reportDate" => $reportDate,
                "tactic" => $tactic,
                "metrics" => $metrics
            ];
            $response = $advertisingClient->requestReport(
                $recordType,
                $data
            );
        } catch (\Exception $e) {
            $response = $e->getMessage();
            $this->logHelperObj->systemLog('Something went wrong while requesting advertising report. Error: '.$response, 5, null, $e);
        }
        return $response;
    }

    /**
     * Request Amazon Advertising Report
     * @param $advertisingClient Client
     * @param $reportDate
     * @param $metrics
     * @param $recordType
     * @param $segment
     * @param $campaignType
     * @return mixed|string
     * @throws \yii\db\Exception
     */
    public function requestSegmentReport($advertisingClient, $reportDate, $metrics, $recordType, $segment, $campaignType=null)
    {
        try {
            $response = $advertisingClient->requestReport(
                $recordType,
                [
                    "segment" => $segment,
                    "reportDate" => $reportDate,
                    // "campaignType" => $campaignType,
                    "metrics" => $metrics
                ]);

            //print_r($response); exit();
        } catch (\Exception $e) {
            echo $response = $e->getMessage();
            $this->logHelperObj->systemLog('Something went wrong while requesting advertising report. Error: '.$response, 5, null, $e);
        }
        return $response;
    }

    /**
     * @param $advertisingClient Client
     * @param $reportId
     * @return mixed|string
     * @throws \yii\db\Exception
     */
    public function getReport($advertisingClient, $reportId)
    {
        try {
            $response = $advertisingClient->getReport($reportId);
        } catch (\Exception $e) {
            $response = $e->getMessage();
            $this->logHelperObj->systemLog('Something went wrong while requesting advertising report. Error: '.$response, 5, null, $e);
        }
        return $response;
    }
    public function getRegion($marketplaceId){

        $marketplaceData =
            [
                'A2Q3Y263D00KWC' => 'na',
                'A2EUQ1WTGCTBG2' => 'na',
                'A1AM78C64UM0Y8'  =>'na',
                'ATVPDKIKX0DER'  =>'na',
                'A2VIGQ35RCS4UG' => 'eu',
                'A1PA6795UKMFR9' => 'eu',
                'A1RKKUPIHCS9HS' => 'eu',
                'AMEN7PMS3EDWL' => 'eu',
                'A13V1IB3VIYZZH' => 'eu',
                'A1F83G8C2ARO7P' => 'eu',
                'APJ6JRA9NG5V4' => 'eu',
                'A1805IZSGTT6HS' => 'eu',
                'A17E79C6D8DWNP' => 'eu',
                'A39IBJ37TRP1C6' => 'fe',
                'A19VAU5U5O7RUS' => 'fe',
                'A33AVAJ2PDY3EV' => 'eu',
                'A21TJRUUN4KGV' => 'eu',
                'AE08WJ6YKNBMC' => 'eu',
                'A2NODRKZP88ZB9' => 'eu',
                'ARBP9OOSHTCHU' => 'eu',
                'A1C3SOZRARQ6R3' => 'eu',
                'A1VC38T7YXB528' => 'fe'
            ];
        return isset($marketplaceData[$marketplaceId]) ? $marketplaceData[$marketplaceId]:'na';
    }

    public function requestV3Report($advertisingClient, $data)
    {
        try {
            $requestData = [
                'name' => $data['reportName'],
                'startDate' => $data['startDate'],
                'endDate' => $data['endDate'],
                'configuration' => [
                    'adProduct' => $data['adProduct'],
                    'groupBy' => $data['groupBy'],
                    'columns' => $data['columns'],
                    'reportTypeId' => $data['reportTypeId'],
                    'format' => 'GZIP_JSON',
                    'timeUnit' => $data['timeUnit']
                ]
            ];
            $response = $advertisingClient->requestReport(
                "reporting",
                $requestData,
                'v3' // report type
            );
        } catch (\Exception $e) {
            $response = $e->getMessage();
            print_r($response);
            exit;
            // $this->logHelperObj->systemLog('Something went wrong while requesting advertising report. Error: '.$response, 5, null, $e);
        }
        return $response;
    }

}
?>
