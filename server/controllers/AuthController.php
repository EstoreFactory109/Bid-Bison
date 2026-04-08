<?php

namespace app\controllers;

use app\components\CommonHelper;
use app\components\DbHelper;
use app\components\GetData;
use app\components\MailHelper;
use app\components\response\ApiResponse;
use app\models\AgencySellerMapping;
use app\models\Country;
use app\models\LoginForm;
use app\models\User;
use Yii;
use yii\helpers\Json;
use yii\helpers\Url;
use yii\rest\Controller;

/**
 * Authorization controller for the `user` module
 * Class AuthController
 * @package app\modules\user\controllers
 * @author <GAMITG>
 */
class AuthController extends Controller
{
    public $mailHelperObj, $commonHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->mailHelperObj = (new MailHelper());
        $this->commonHelperObj = (new CommonHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * User login api
     * @return array
     */
    public function actionLogin()
    {
        try {
            $json = file_get_contents('php://input');
            $postData = Json::decode($json);
            if (isset($postData['username']) && isset($postData['password']) && !empty($postData['username']) && !empty($postData['password'])) {
                $model = new LoginForm();
                if ($model->load(['LoginForm' => $postData])) {
                    $userResponse = $model->userLogin();
                    if ($userResponse['status']) {
                        /** @var User $userData */
                        $userData = $userResponse['data'];
                        if(empty($userData['email_verify']) && $userData['email_verify'] != 1) {
                            $data = [
                                'auth_token' => null,
                                'user_data' => [
                                    'id' => $userData->id,
                                    'name' => $userData->name,
                                    'email' => $userData->email,
                                    'contact_no' => $userData->contact_no,
                                    'login_source' => 'direct_login', // User came from direct login
                                ],
                                'serverCredential' => null,
                                'rdsCredential' => null,
                                'currencyCode' => null,
                               
                            ];
                            return ApiResponse::getJson(ApiResponse::VALIDATION_ERROR, false, 'your email is not verified.', $data);
                        }
                        if(empty($userData->deleted_at)) {
                            $jwtToken = \Yii::$app->jwtService->generateToken($userData->id);
                            // Set login_source before getting attributes
                            $userData->login_source = 'direct_login';
                            $uData = $userData->getAttributes(null, ['password', 'password_reset_token', 'access_token', 'auth_key',
                                'db_name',
                                'amazon_advertising_client_id', 'amazon_advertising_client_secret', 'amazon_advertising_return_url',
                                'amazon_advertising_response', 'amazon_advertising_access_token', 'amazon_advertising_refresh_token',
                                'amazon_advertising_access_token_expiry', 'amazon_advertising_token_type','verification_code']);
                            
                            // Manually add login_source since it's not a database field
                            $uData['login_source'] = 'direct_login';
                            
                            $currencyCode =null;

                            $userObj = new User();
                            $checkUserCredential = $userObj->getUserCredentials($uData['id']);
                            $uData['is_user_credential'] = $checkUserCredential;
                            $photo = $userObj->getUserImage($userData);
                            $uData['photo'] = $photo;
                            $uData['campaign_filter'] = null;

                            $uData['sub_user'] = null;
                            if($uData['user_type'] == User::ROLE_USER) {
                                $sellerMappingData = AgencySellerMapping::find()->andWhere(['agency_id' => $userData['id']])->asArray()->one();
                                $sellerId = isset($sellerMappingData['seller_id']) ? $sellerMappingData['seller_id'] : 0;
                                $subUser = User::find()->select(['id','name','email','seller_name','company_name','created_at','updated_at'])
                                    ->andWhere(['id' => $sellerId])->andWhere(['deleted_at' => null])->one();
                                if(!empty($subUser)) {
                                    $jwtTokenSub = \Yii::$app->jwtService->generateToken($subUser->id);
                                    $uData['sub_user']['id'] = $subUser->id;
                                    $uData['sub_user']['name'] = $subUser->name;
                                    $uData['sub_user']['email'] = $subUser->email;
                                    $uData['sub_user']['seller_name'] = $subUser->seller_name;
                                    $uData['sub_user']['company_name'] = $subUser->company_name;
                                    $uData['sub_user']['created_at'] = $subUser->created_at;
                                    $uData['sub_user']['updated_at'] = $subUser->updated_at;
                                    $uData['sub_user']['auth_token'] = $jwtTokenSub;
                                    $uData['sub_user']['login_source'] = 'direct_login'; // User came from direct login
                                }
                            }

                            $data = [   
                                'auth_token' => $jwtToken,
                                'user_data' => $uData,
                                'serverCredential' => null,
                                'rdsCredential' => null,
                                'currencyCode' => $currencyCode,
                                
                            ];
                            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, Yii::$app->params['USER_DATA_FOUND'], $data);
                        } else {
                            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Your account is deleted.');
                        }

                    } else {
                        return ApiResponse::getJson($userResponse['code'], $userResponse['status'], $userResponse['message']);
                    }
                } else {
                    return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, false, Yii::$app->params['INVALID_DATA']);
                }
            } else {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, Yii::$app->params['INVALID_DATA']);
            }
        } catch (\Exception $e) {
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    public function actionUserToken()
    {
        try {
            $json = file_get_contents('php://input');
            $postData = Json::decode($json);
            if(!empty($postData)) {
                $token = isset($postData['token']) ? $postData['token'] : null;
                $encrypt_method = "AES-256-CBC";
                $key = hash( 'sha256', PASSWORD_ENCRYPT_KEY );
                $iv = substr( hash( 'sha256', PASSWORD_ENCRYPT_IV ), 0, 16 );
                $userId = openssl_decrypt($token, $encrypt_method, $key, 0, $iv );
                if (($model = User::findOne($userId)) !== null) {
                    $jwtToken = \Yii::$app->jwtService->generateToken($model->id);
                    // Set login_source before getting attributes
                    $model->login_source = 'switch_user';
                    $uData = $model->getAttributes(null, ['password', 'password_reset_token', 'access_token', 'auth_key',
                        'db_name',
                        'amazon_advertising_client_id', 'amazon_advertising_client_secret', 'amazon_advertising_return_url',
                        'amazon_advertising_response', 'amazon_advertising_access_token', 'amazon_advertising_refresh_token',
                        'amazon_advertising_access_token_expiry', 'amazon_advertising_token_type','verification_code']);
                    
                    // Manually add login_source since it's not a database field
                    $uData['login_source'] = 'switch_user';
                    
                    $currencyCode = null;

                    $data = [
                        'auth_token' => $jwtToken,
                        'user_data' => $uData,
                        'currencyCode' => $currencyCode,
                    ];
                    return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
                } else {
                    return ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
                }
            } else {
                return ApiResponse::getJson(ApiResponse::BAD_REQUEST_CODE, false, Yii::$app->params['INVALID_DATA']);
            }
        } catch (\Exception $e) {
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, Yii::$app->params['TRY_AGAIN'], null, null, $e);
        }
    }

    /**
     * Seller sign-up api
     * @return array
     */
    public function actionSignUp()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $checkEmail = User::find()->andWhere(['email' => $post['email']])
                    ->andWhere(['deleted_at' => null])->asArray()->one();
                if(!empty($checkEmail)) {
                    return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Email address already exists.');
                }
                $verificationCode = $this->commonHelperObj->generateNumericOTP(6);
                $model = new User();
                $model->load(['User' => $post]);
                $model->password = md5($model->password);
                $model->rds_credential_id = 1;
                $model->server_credential_id = 1;
                $model->verification_code = $verificationCode;
                if(empty($model->user_type)) {
                    $model->user_type = User::ROLE_SELLER;
                }
                $model->seller_name = isset($post['name']) ? $post['name'] :null;
                $model->migration_status = 0; // pending
                if ($model->validate()) {
                    if ($model->save(false)) {
                        $dbHelperObj = new DbHelper();
                        $userDb = $dbHelperObj->createUserDb($model);
                        if ($userDb) {
                            $model->db_name = $userDb;
                            User::updateAll(['db_name' => $userDb], ['id' => $model->id]);
                        }
                        //$jwtToken = \Yii::$app->jwtService->generateToken($model->id);
                        $uData = $model->getAttributes(['id', 'name', 'email', 'contact_no']);
                        $currencyCode = null;
                        $data = [
                            'auth_token' => null,
                            'user_data' => $uData,
                            'currencyCode' => $currencyCode
                        ];
                        $this->sendEmailForVerification($model, $verificationCode);
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Your account has been sign-up successfully.', $data);
                    } else {
                        $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'User did not Sign-up');
                    }
                } else {
                    $result = ApiResponse::getJson(ApiResponse::VALIDATION_ERROR, false, 'Data Validation Errors', $model->errors);
                }

            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on sign-up user', null, null, $e);
        }
        return $result;

    }

    public function sendEmailForVerification($user, $code = ''){
        if($user){
            $emailBody = '<div class="cus-table " style="margin-top: 0px;padding:70px 40px;background-color:#fff">
                            <h3 style="font-size:17px;margin-top:0px;font-weight: normal;">Dear <span style="color:#e6332a ;font-weight:700">'.$user->name.',</span></h3>
                     
                            <p style="line-height:28px">Your account verification code is: <b>'.$code.'</b> </p>
                            
                            <p style="line-height:28px;margin-bottom: 0;">Best regards, </p>
                            <p style="line-height:28px;font-weight: bold;">Team Estore Factory</p>
                    
                        </div>
                    ';
            $this->mailHelperObj->sendMail2($user, $user->email, FROM_EMAIL, 'Account Verification', $emailBody);
        }
    }

    public function actionCheckVerificationCode()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $userId = isset($post['user_id']) ? $post['user_id'] : 0;
                if($model = User::findOne($userId)) {
                    $code = isset($post['verification_code']) ? $post['verification_code'] : null;
                    if($code == $model->verification_code) {
                        $model->email_verify = 1;
                        $model->save(false);
                        $data['is_valid'] = 1;
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, "Your verification code is valid.", $data);
                    } else {
                        $data['is_valid'] = 0;
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, false, "Your verification code is not valid", $data);
                    }
                } else {
                    $result = ApiResponse::getJson(ApiResponse::VALIDATION_ERROR, false, "User not found.", null);
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch(\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on account verification code', null, null, $e);
        }
        return $result;
    }

    /**
     * Seller forgot password api
     * @return array
     */
    public function actionForgotPassword()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $user = User::find()->andWhere(['email' => $post['email']])->one();
                if(!empty($user)) {
                    $this->sendEmailForForgotPassword($user);
                    $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Link to reset your password has been sent to your email.');
                } else {
                    $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'We can not find a user with that e-mail address.');
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on forgot password', null, null, $e);
        }
        return $result;
    }

    public function sendEmailForForgotPassword($user){
        if($user){
            $uEmail = GetData::Encryptor('encrypt', $user->email);
            $emailBody = '<div class="cus-table " style="margin-top: 0px;padding:70px 40px;background-color:#fff">
                            <h3 style="font-size:17px;margin-top:0px;font-weight: normal;">Dear <span style="color:#e6332a ;font-weight:700">'.$user->name.',</span></h3>
                     
                            <p style="line-height:28px">You have requested to reset password of your Estore Factory account with this Email '.$user->email.'. Please click this link to reset your password.</p>
                            <a href="'.APP_URL.'/reset-password?email='.$uEmail.'">
                            <button style="background: #e6332a;color: #fff;border: none;padding: 14px 35px;font-size: 14px;font-weight: 600;cursor: pointer; margin-bottom: 20px;border-radius: 40px;">Reset Password</button>
                            </a>
                            <p style="line-height:28px;margin-bottom: 0;">Best regards, </p>
                            <p style="line-height:28px;font-weight: bold;">Team Estore Factory</p>
                    
                        </div>
                    ';
            $this->mailHelperObj->sendMail2($user, $user->email, FROM_EMAIL, 'Reset Password', $emailBody);
        }
    }

    /**
     * Seller reset password api
     * @return array
     */
    public function actionResetPassword()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if(!empty($post)) {
                $decryptEmail = GetData::Encryptor('decrypt', $post['email_token']);
                $user = User::find()->andWhere(['email' => (string)$decryptEmail])
                    ->andWhere(['deleted_at' => null])->one();
                if(!empty($user)) {
                    User::updateAll(['password' => md5($post['password']), 'updated_at' => time()], ['id' => $user->id]);
                    $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Your password changed successfully.');
                } else {
                    $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'User not found');
                }
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch(\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on reset password', null, null, $e);
        }
        return $result;
    }

    /**
     * Get country list api
     * @return array
     */
    public function actionGetCountry()
    {
        try {
            $countries = Country::find()->select(['country_name', 'ISO2', 'ISO3', 'top_level_domain', 'phone_code'])
                ->asArray()->all();
            $countryData = [];
            foreach ($countries as $country) {
                $countryCode = $country['top_level_domain'];
                $flagURL = Url::to(Yii::getAlias('@web') . '/flags/' . $countryCode . '.png', true);
                $countryData[] = $country + ['flag_url' => $flagURL];
            }
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $countryData);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on user switch plan', null, null, $e);
        }
        return $result;
    }

    /**
     * Check migration status for a user (polling endpoint)
     */
    public function actionCheckMigrationStatus()
    {
        try {
            $json = file_get_contents('php://input');
            $postData = Json::decode($json);
            $userId = isset($postData['user_id']) ? $postData['user_id'] : 0;
            $user = User::findOne($userId);
            if ($user) {
                $data = ['migration_status' => (int) $user->migration_status];
                $message = $user->migration_status == 1 ? 'Account setup complete.' : ($user->migration_status == 2 ? 'Account setup failed. Please contact support.' : 'Account setup in progress.');
                return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, $message, $data);
            }
            return ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
        } catch (\Exception $e) {
            return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Something went wrong.', null, null, $e);
        }
    }

    public function actionFilterData()
    {
         try {
            $data = [
                'campaign_type' => [
                    'SPONSORED_PRODUCTS' => 'Sponsored Products',
                    'SPONSORED_BRANDS' => 'Sponsored Brands',
                    'SPONSORED_DISPLAY' => 'Sponsored Display',
                    'SPONSORED_TELEVISION' => 'Sponsored TV'
                ],
                'campaign_status' => [
                    'ENABLED' => 'ENABLED',
                    'PAUSED' => 'PAUSED',
                    'ARCHIVED' => 'ARCHIVED'
                ],
                'keyword_status' => [
                    'enabled' => 'ENABLED',
                    'paused' => 'PAUSED',
                    'archived' => 'ARCHIVED'
                ],
                'keyword_type' => [
                    'exact' => 'Exact',
                    'broad' => 'Board',
                    'phrase' => 'Phrase',
                ],
                'product_ad_status' => [
                    'Advertised' => 'Advertised',
                    'Non Advertised' => 'Non Advertised',
                ],
                'targeting_type' => [
                    'manual' => 'Manual',
                    'auto' => 'Auto',
                ],
                'match_type' => [
                    'EXACT' => 'Exact',
                    'BROAD' => 'Broad',
                    'PHRASE' => 'Phrase',
                ],
                'keyword_state' => [
                    'ENABLED' => 'ENABLED',
                    'PAUSED' => 'PAUSED',
                    'DISABLED' => 'DISABLED',
                ],
                'metrics' => [
                    'impressions' => 'Impressions',
                    'clicks' => 'Clicks',
                    'spend' => 'Cost',
                    'sales' => 'Total Sales',
                    'orders' => 'Orders',
                    'units_sold' => 'Units Sold',
                    'CPC' => 'CPC',
                    'ACoS' => 'ACoS',
                    'RoAS' => 'RoAS',
                    'CTR' => 'CTR',
                    'CPM' => 'CPM',
                    'SPM' => 'SPM',
                    'total_acos'=> 'Total ACoS',
                    'RoAS_per' => 'RoAS %',
                    'unit_ordered'=> 'Orderes',
                    'SPC' => 'SPC',
                    'sales14d'=> 'Attributed Sales (14 Day)',
                    'ad_sales_percentage' => 'Ad Sales Percentage',
                    'CVR' => 'Conversion Rate',
                ],
            ];
            return ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            return ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get filter data', null, null, $e);
        }
    }
}
