<?php

namespace app\controllers;

use app\components\CommonHelper;
use app\components\ConsoleRunner;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\response\ApiResponse;
use app\models\AppConfiguration;
use app\models\User;
use app\models\UserCredentials;
use app\models\UserCredentialsSearch;
use app\models\UserTimezone;
use app\modules\advertising\components\amazonAdvertising\Client;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingService;
use Yii;
use yii\helpers\Json;
use yii\rest\Controller;
use yii\web\NotFoundHttpException;
use yii\web\UploadedFile;

class UserSettingController extends Controller
{
    public $logHelperObj, $consoleRunner, $amazonAdvertisingHelperObj, $marketplaceHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        $this->amazonAdvertisingHelperObj = (new AmazonAdvertisingService());
        $this->marketplaceHelperObj = (new MarketplaceHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionGenerateRefreshToken()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $userData = \Yii::$app->jwtService->getUserData();
                $userId = $userData->id;
                $model = new UserCredentials();
                UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                AppConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $appConfig = AppConfiguration::find()->asArray()->one();

                $authCode = isset($post['spapi_oauth_code']) ? $post['spapi_oauth_code'] : null;
                $selling_partner_id = isset($post['selling_partner_id']) ? $post['selling_partner_id'] : null;
                $seller_name = isset($post['seller_name']) ? $post['seller_name'] : null;
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $otherMarketplaceIds = isset($post['other_marketplace_ids']) ? $post['other_marketplace_ids'] : [];
                $clientId = isset($appConfig['lwa_client_id']) ? $appConfig['lwa_client_id'] : LWA_CLIENT_ID;
                $clientSecret = isset($appConfig['lwa_client_secret']) ? $appConfig['lwa_client_secret'] : LWA_CLIENT_SECRET;
                $returnUrl = isset($appConfig['lwa_return_url']) ? $appConfig['lwa_return_url'] : LWA_RETURN_URL;
                $checkCredentials = UserCredentials::find()
                    ->andWhere(['credential_type' => 'SP-API'])->andWhere(['marketplace_id' => $marketplaceId])->one();
                if (!empty($checkCredentials)) {
                    $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Credentials has been already exits for this marketplace');
                } else {
                    $response = $this->amazonAdvertisingHelperObj->getAuthorizationToken($authCode, $returnUrl, $clientId, $clientSecret);
                    if (isset($response['refresh_token']) && !empty($response['refresh_token'])) {
                        $this->storeSpApiCredentials($response, $marketplaceId, $seller_name, $selling_partner_id, 1);
                        $this->consoleRunner->run("scheduler/insert-sp-schedule {$userId} {$marketplaceId}");
                        sleep(2);
                        // store other marketplace id logic
                        if (!empty($otherMarketplaceIds)) {
                            foreach ($otherMarketplaceIds as $otherMarketplaceId) {
                                $this->storeSpApiCredentials($response, $otherMarketplaceId, $seller_name, $selling_partner_id, 0);
                                $this->consoleRunner->run("scheduler/insert-sp-schedule {$userId} {$otherMarketplaceId}");
                                sleep(2);
                            }
                        }
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Credentials Added', $model->getAttributes());
                    } else {
                        $errorMsg = 'Refresh token not found';
                        if (is_array($response)) {
                            $amazonError = isset($response['error']) ? $response['error'] : '';
                            $amazonDesc = isset($response['error_description']) ? $response['error_description'] : '';
                            if (!empty($amazonError)) {
                                $errorMsg = "Amazon error: {$amazonError} - {$amazonDesc}";
                            }
                        }
                        $this->logHelperObj->adminSystemLog(
                            $userData->id,
                            "SP-API token exchange failed: {$errorMsg} | redirect_uri={$returnUrl} | client_id=" . substr($clientId, 0, 15) . '...',
                            "Error", 400, null
                        );
                        $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, $errorMsg);
                    }
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on add user credentials', null, null, $e);
            $this->logHelperObj->adminSystemLog($userData->id, 'Something went wrong on add user credentials', "Error", $e->getCode(), $e);

        }
        \Yii::error("generate-refresh-token response: " . Json::encode($result), __METHOD__);
        return $result;
    }

    protected function storeSpApiCredentials($response, $marketplaceId, $seller_name, $selling_partner_id, $is_cogs_consider = 0)
    {

        $model = new UserCredentials();
        UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
        AppConfiguration::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
        $appConfig = AppConfiguration::find()->asArray()->one();
        $clientId = isset($appConfig['lwa_client_id']) ? $appConfig['lwa_client_id'] : LWA_CLIENT_ID;
        $clientSecret = isset($appConfig['lwa_client_secret']) ? $appConfig['lwa_client_secret'] : LWA_CLIENT_SECRET;
        $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
        $credential_details = [
            'access_token' => $response['access_token'],
            'refresh_token' => $response['refresh_token'],
            'seller_name' => $seller_name,
            'client_id' => $clientId,
            'client_secret' => $clientSecret,
            'access_key' => isset($appConfig['aws_access_key']) ? $appConfig['aws_access_key'] : AWS_ACCESS_KEY,
            'secret_key' => isset($appConfig['aws_secret_key']) ? $appConfig['aws_secret_key'] : AWS_SECRET_KEY,
            'role_arn' => isset($appConfig['lwa_arn']) ? $appConfig['lwa_arn'] : LWA_ARN,
            'selling_partner_id' => $selling_partner_id,
            'region' => $marketplaceData['region_name']
        ];
        $model->app_id = '';
        $model->app_type = 'Marketplace';
        $model->credential_type = UserCredentials::SP_API_TPYE;
        $model->credential_details = Json::encode($credential_details);
        $model->marketplace_id = $marketplaceId;
        $model->marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
        $model->status = 1;
        $model->is_cogs_consider = $is_cogs_consider;
        //$model->is_connected = 1;
        $model->region = $marketplaceData['region_name'];
        $model->save(false);

        $checkTimezone = UserTimezone::find()->andWhere(['user_id' => \Yii::$app->params['loggedUserData']['user']['id']])
            ->andWhere(['marketplace_id' => $marketplaceId])->asArray()->one();
        if(empty($checkTimezone)) {
            $timezone = $this->marketplaceHelperObj->getTimezoneWordByMarketplaceId($marketplaceId);
            $userTimezoneModel = new UserTimezone();
            $userTimezoneModel->user_id = \Yii::$app->params['loggedUserData']['user']['id'];
            $userTimezoneModel->time_zone = $timezone;
            $userTimezoneModel->marketplace_id = $marketplaceId;
            $userTimezoneModel->marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
            $userTimezoneModel->region = $marketplaceData['region_name'];
            $userTimezoneModel->created_at = time();
            $userTimezoneModel->updated_at = time();
            $userTimezoneModel->save(false);
        }

    }

    /**
     * Get user credentials data
     * @return array
     */
    public function actionUserCredentials()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'] ?? null;
            $dbName = is_object($user) ? $user->db_name : (is_array($user) ? ($user['db_name'] ?? null) : null);
            if (empty($dbName)) {
                return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'User database configuration not found. Please re-login.');
            }
            UserCredentials::setDb($dbName);
            $appConfig = AppConfiguration::find()->select(['lwa_application_id','lwa_client_id','lwa_return_url','advertising_client_id','advertising_return_url'])
                ->asArray()->one();
            if (empty($appConfig)) {
                $appConfig = [];
            }
            if (empty($appConfig['lwa_application_id'])) {
                $appConfig['lwa_application_id'] = defined('LWA_APPLICATION_ID') ? LWA_APPLICATION_ID : '';
            }
            if (empty($appConfig['lwa_client_id'])) {
                $appConfig['lwa_client_id'] = defined('LWA_CLIENT_ID') ? LWA_CLIENT_ID : '';
            }
            if (empty($appConfig['lwa_return_url'])) {
                $appConfig['lwa_return_url'] = defined('LWA_RETURN_URL') ? LWA_RETURN_URL : '';
            }
            if (empty($appConfig['advertising_client_id'])) {
                $appConfig['advertising_client_id'] = defined('ADVERTISING_CLIENT_ID') ? ADVERTISING_CLIENT_ID : '';
            }
            if (empty($appConfig['advertising_return_url'])) {
                $appConfig['advertising_return_url'] = defined('ADVERTISING_RETURN_URL') ? ADVERTISING_RETURN_URL : '';
            }
            $data['list'] = [];
            $data['app_config'] = $appConfig;
            try {
                $searchModel = new UserCredentialsSearch();
                $dataProvider = $searchModel->search(['UserCredentialsSearch' => $this->request->queryParams]);
                $dataProvider->pagination = false;
                $userCredentialData = $dataProvider->getModels();
                if (!empty($userCredentialData)) {
                    foreach ($userCredentialData as $credential) {
                        $newCredential = $credential->getAttributes();
                        $newCredential['profile_id'] = null;
                        if(!empty($newCredential['credential_details'])) {
                            $credentialDetails = Json::decode($newCredential['credential_details']);
                            $newCredential['profile_id'] = isset($credentialDetails['profile_id']) ? $credentialDetails['profile_id'] : null;
                        }
                        $data['list'][] = $newCredential;
                    }
                }
            } catch (\Exception $e) {
                // User tables may not be ready yet (migration still running)
                \Yii::warning("User credentials table not ready for db {$dbName}: " . $e->getMessage(), __METHOD__);
            }
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Credentials Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get apps', null, null, $e);
        }
        return $result;
    }

    public function actionUpdateSpCredential()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $userData = \Yii::$app->jwtService->getUserData();
                $userId = $userData->id;
                $model = new UserCredentials();
                UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $region = isset($post['region']) ? $post['region'] : null;
                $otherMarketplaceIds = isset($post['other_marketplace_ids']) ? $post['other_marketplace_ids'] : [];
                $userCredential = UserCredentials::find()->andWhere(['region' => $region, 'credential_type' => 'SP-API'])->asArray()->one();
                $credential_details = json_decode($userCredential['credential_details'],1);
                $seller_name = $credential_details['seller_name'];
                $selling_partner_id = isset($credential_details['selling_partner_id']) ? $credential_details['selling_partner_id'] :null;
                $response =[
                    'access_token' => isset($credential_details['access_token']) ? $credential_details['access_token'] : null,
                    'refresh_token' => $credential_details['refresh_token']
                ];
                if (!empty($userCredential)) {
                    if (!empty($otherMarketplaceIds)) {
                        foreach ($otherMarketplaceIds as $otherMarketplaceId) {
                            $this->storeSpApiCredentials($response, $otherMarketplaceId, $seller_name, $selling_partner_id, 0);
                            //$this->consoleRunner->run("scheduler/insert-sp-schedule {$userId} {$otherMarketplaceId}");
                            sleep(2);
                        }
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Credentials Added', $model->getAttributes());

                    }
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on update user credentials', null, null, $e);
            $this->logHelperObj->adminSystemLog($userData->id, 'Something went wrong on update user credentials', "Error", $e->getCode(), $e);

        }
        return $result;
    }

    /**
     * @return array
     */
    public function actionGenerateAdRefreshToken()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            $userId = \Yii::$app->params['loggedUserData']['user']['id'];
            $model = User::find()->andWhere(['id' => $userId])->one();
            $appConfig = AppConfiguration::find()->asArray()->one();
            if (!empty($post)) {
                $authCode = $post['ad_code'];
                $marketplaceId = $post['marketplace_id'];
                $seller_name = isset($post['seller_name']) ? $post['seller_name'] : null;
                $clientId = !empty($appConfig['advertising_client_id']) ? $appConfig['advertising_client_id'] : (defined('ADVERTISING_CLIENT_ID') ? ADVERTISING_CLIENT_ID : '');
                $clientSecret = !empty($appConfig['advertising_client_secret']) ? $appConfig['advertising_client_secret'] : (defined('ADVERTISING_CLIENT_SECRET') ? ADVERTISING_CLIENT_SECRET : '');
                $returnUrl = !empty($appConfig['advertising_return_url']) ? $appConfig['advertising_return_url'] : (defined('ADVERTISING_RETURN_URL') ? ADVERTISING_RETURN_URL : '');
                $region = $this->amazonAdvertisingHelperObj->getRegion($marketplaceId);
                $response = $this->amazonAdvertisingHelperObj->getAuthorizationToken($authCode, $returnUrl, $clientId, $clientSecret);

                if (isset($response['refresh_token']) && !empty($response['refresh_token'])) {
                    $config = [
                        "clientId" => $clientId,
                        "clientSecret" => $clientSecret,
                        "refreshToken" => $response['refresh_token'],
                        "region" => $region,
                        "apiType" => "", // Sponsored Product
                        "sandbox" => false,
                    ];
                    $client = new Client($config);
                    $tokenResponse = $client->doRefreshToken();
                    $advertisingResponseArray = Json::decode($tokenResponse['response']);
                    $adProfileData = $client->listProfiles();
                    if ($adProfileData['success']) {
                        $advertisingResponse = $adProfileData['response'];

                        $model->amazon_advertising_client_id = $clientId;
                        $model->amazon_advertising_client_secret = $clientSecret;
                        $model->amazon_advertising_return_url = $returnUrl;
                        $model->amazon_advertising_response = $advertisingResponse;
                        $model->amazon_advertising_access_token = isset($advertisingResponseArray['access_token']) ? $advertisingResponseArray['access_token'] : null;
                        $model->amazon_advertising_refresh_token = isset($advertisingResponseArray['refresh_token']) ? $advertisingResponseArray['refresh_token'] : null;
                        $model->amazon_advertising_token_type = isset($advertisingResponseArray['token_type']) ? $advertisingResponseArray['token_type'] : null;
                        $model->amazon_advertising_access_token_expiry = isset($advertisingResponseArray['expires_in']) ? $advertisingResponseArray['expires_in'] : null;
                        $model->save(false);

                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Advertising Profile Data', $advertisingResponse);
                    } else {
                        $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Advertising Profile data not found.');
                    }
                } else {
                    $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Refresh token not found.');
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on add user advertising credentials', null, null, $e);
            $this->logHelperObj->userSystemLog($model, 'Something went wrong on add user advertising credentials', "Error", $e->getCode(), $e);

        }
        return $result;
    }

    public function actionSaveAdProfile()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $userId = \Yii::$app->params['loggedUserData']['user']['id'];
                $adProfileIds = $post['ad_profile_ids'];
                $isError = false;
                $user = User::find()->andWhere(['id' =>$userId])->one();
                UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
                $appConfig = AppConfiguration::find()->asArray()->one();
                foreach ($adProfileIds as $adProfileId) {
                    $advertisingResponseArr = JSon::decode($user->amazon_advertising_response);
                    $key = array_search($adProfileId, array_column($advertisingResponseArr, 'profileId'));
                    $profileData = isset($advertisingResponseArr[$key]) ? $advertisingResponseArr[$key] : null;
                    $model = UserCredentials::findBySql("SELECT * FROM user_credentials WHERE app_type=:app_type AND credential_type=:credential_type AND JSON_EXTRACT(credential_details, \"$.profile_id\") =:profile_id ", [':app_type' => 'Marketplace', ':credential_type' => 'Advertising-API', ':profile_id' => $adProfileId])->one();
                    $isNewCredential = false;
                    if (!$model) {
                        $model = new UserCredentials();
                        $isNewCredential = true;
                    }

                    $marketplaceId = (isset($profileData['accountInfo']['marketplaceStringId'])) ? $profileData['accountInfo']['marketplaceStringId'] : null;
                    $adSellerName = (isset($profileData['accountInfo']['name'])) ? $profileData['accountInfo']['name'] : $user->name;
                    $adSellerType = (isset($profileData['accountInfo']['type'])) ? $profileData['accountInfo']['type'] : '';
                    $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                    $region = $this->amazonAdvertisingHelperObj->getRegion($marketplaceId);
                    $credential_details = [
                        'seller_id' => (isset($profileData['accountInfo']['id'])) ? $profileData['accountInfo']['id'] : null,
                        'marketplace_id' => $marketplaceId,
                        'country_code' => isset($profileData['countryCode']) ? $profileData['countryCode'] :null,
                        'currency_code' => isset($profileData['currencyCode']) ? $profileData['currencyCode']:null,
                        'daily_budget' => isset($profileData['dailyBudget']) ? $profileData['dailyBudget'] : 0,
                        'time_zone' => isset($profileData['timezone']) ? $profileData['timezone'] :null,
                        'return_url' => !empty($appConfig['advertising_return_url']) ? $appConfig['advertising_return_url'] : (defined('ADVERTISING_RETURN_URL') ? ADVERTISING_RETURN_URL : ''),
                        'access_token' => $user->amazon_advertising_access_token,
                        'refresh_token' => $user->amazon_advertising_refresh_token,
                        'seller_name' => $adSellerName,
                        'seller_type' => $adSellerType,
                        'client_id' => $user->amazon_advertising_client_id,
                        'client_secret' => $user->amazon_advertising_client_secret,
                        'token_type' => $user->amazon_advertising_token_type,
                        'access_token_expiry' => $user->amazon_advertising_access_token_expiry,
                        'profile_id' => $adProfileId,
                        "region" => isset($region) ? $region : "na",
                    ];


                    $model->app_id = '';
                    $model->app_type = 'Marketplace';
                    $model->credential_type = UserCredentials::ADVERTISING_API_TYPE;
                    $model->credential_details = Json::encode($credential_details);
                    $model->marketplace_id = $marketplaceId;
                    $model->marketplace = $marketplaceData['name'];
                    $model->region = isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null;
                    $model->status = 1;
                    $model->save(false);

                    $checkTimezone = UserTimezone::find()->andWhere(['user_id' => \Yii::$app->params['loggedUserData']['user']['id']])
                        ->andWhere(['marketplace_id' => $marketplaceId])->asArray()->one();
                    if(empty($checkTimezone)) {
                        $timezone = $this->marketplaceHelperObj->getTimezoneWordByMarketplaceId($marketplaceId);
                        $userTimezoneModel = new UserTimezone();
                        $userTimezoneModel->user_id = \Yii::$app->params['loggedUserData']['user']['id'];
                        $userTimezoneModel->time_zone = $timezone;
                        $userTimezoneModel->marketplace_id = $marketplaceId;
                        $userTimezoneModel->marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                        $userTimezoneModel->region = isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null;
                        $userTimezoneModel->created_at = time();
                        $userTimezoneModel->updated_at = time();
                        $userTimezoneModel->save(false);
                    }

                    if ($isNewCredential) {
                        $userId = Yii::$app->user->id;
                        $this->consoleRunner->run("scheduler/insert-ad-schedule {$userId} {$marketplaceId}");
                        sleep(2);
                    }
                }
                if (!$isError) {
                    $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Ad Profile Id has been Added');
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $user_id = \Yii::$app->params['loggedUserData']['user']['id'];
            $user = User::find()->andWhere(['id' =>$user_id])->one();
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on add advertising profile id', null, null, $e);
            $this->logHelperObj->userSystemLog($user, 'Something went wrong on add advertising profile id', "Error", $e->getCode(), $e);
        }
        return $result;
    }

}
