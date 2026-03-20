<?php

namespace app\controllers;

use app\components\CommonHelper;
use app\components\GetData;
use app\components\MailHelper;
use app\models\AgencySellerMapping;
use app\models\User;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\response\ApiResponse;
use app\models\UserSearch;
use http\Url;
use Yii;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;
use yii\rest\Controller;
use yii\web\UploadedFile;

/**
 * UserController implements the CRUD actions for User model.
 */
class UserController extends Controller
{
    public $logHelperObj, $dbHelperObj, $mailHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->mailHelperObj = (new MailHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * Renders the index view for the module
     * @return string
     */
    public function actionIndex()
    {
        try {
            $searchModel = new UserSearch();
            $dataProvider = $searchModel->search(['UserSearch' => Yii::$app->request->queryParams]);
            $dataProvider->pagination->pageSizeLimit = [LOWER_PAGE_SIZE, UPPER_PAGE_SIZE];
            $userData = $this->getUserServerData($dataProvider);
            $data['records'] = $userData;
            $data['pagination'] = CommonHelper::getPaginationData($dataProvider);
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get user list', null, null, $e);
        }
        return $result;
    }

    /**
     * @param ActiveDataProvider $dataProvider
     * @return array
     */
    protected function getUserServerData($dataProvider)
    {
        $sellerMapping = AgencySellerMapping::find()->andWhere(['<>', 'seller_id', 0])->asArray()->all();
        $sellerList = [];
        if(!empty($sellerMapping)) {
            foreach ($sellerMapping as $item) {
                $sellerList[$item['agency_id']][] = $item['seller_id'];
            }
        }
        $userData = $dataProvider->getModels();
        $data = [];
        $userObj = new User();
        foreach ($userData as $user) {
            //$serverData = ($user->serverCredential) ? $user->serverCredential : [];
            //$rdsData = ($user->rdsCredential) ? $user->rdsCredential : [];
            $photo = $userObj->getUserImage($user);
            $userRow = $user->getAttributes();
            $userRow['password'] = null;
            $userRow['db_name'] = null;
            $userRow['amazon_advertising_client_id'] = null;
            $userRow['amazon_advertising_client_secret'] = null;
            $userRow['amazon_advertising_return_url'] = null;
            $userRow['amazon_advertising_response'] = null;
            $userRow['amazon_advertising_access_token'] = null;
            $userRow['amazon_advertising_refresh_token'] = null;
            $userRow['amazon_advertising_access_token_expiry'] = null;
            $userRow['amazon_advertising_token_type'] = null;
            $userRow['photo'] = $photo;
            $userRow['serverCredential'] = null; //$serverData;
            $userRow['rdsCredential'] = null; //$rdsData;
            $userRow['seller_ids'] = isset($sellerList[$user->id]) ? $sellerList[$user->id] : [];
            $data[] = $userRow;
        }
        return $data;
    }

    public function actionSwitchUser($id)
    {
        try {
            if (($model = User::findOne($id)) !== null) {
                $userData = $model->getAttributes(null, ['password', 'password_reset_token', 'access_token', 'auth_key']);
                
                // Manually add login_source since it's not a database field
                $userData['login_source'] = 'switch_user';
                
                $jwtToken = \Yii::$app->jwtService->generateToken($id);
                $serverData = ($model->serverCredential) ? $model->serverCredential : null;
                $rdsData = ($model->rdsCredential) ? $model->rdsCredential : null;

                $userObj = new User();
                $checkUserCredential = $userObj->getUserCredentials($id);
                $userData['is_user_credential'] = $checkUserCredential;
                $userData['db_name'] = null;
                $photo = $userObj->getUserImage($model);
                $userData['photo'] = $photo;
                $userData['campaign_filter'] = null;
                $userData['amazon_advertising_client_id'] = null;
                $userData['amazon_advertising_client_secret'] = null;
                $userData['amazon_advertising_return_url'] = null;
                $userData['amazon_advertising_response'] = null;
                $userData['amazon_advertising_access_token'] = null;
                $userData['amazon_advertising_refresh_token'] = null;
                $userData['amazon_advertising_access_token_expiry'] = null;
                $userData['amazon_advertising_token_type'] = null;
                $userData['sub_user'] = null;
                if($userData['user_type'] == User::ROLE_USER) {
                    $sellerMappingData = AgencySellerMapping::find()->andWhere(['agency_id' => $userData['id']])->asArray()->one();
                    $sellerId = isset($sellerMappingData['seller_id']) ? $sellerMappingData['seller_id'] : 0;
                    $subUser = User::find()->select(['id','name','email','seller_name','company_name','created_at','updated_at'])
                        ->andWhere(['id' => $sellerId])->andWhere(['deleted_at' => null])->one();
                    if(!empty($subUser)) {
                        $jwtTokenSub = \Yii::$app->jwtService->generateToken($subUser->id);
                        $userData['sub_user']['id'] = $subUser->id;
                        $userData['sub_user']['name'] = $subUser->name;
                        $userData['sub_user']['email'] = $subUser->email;
                        $userData['sub_user']['seller_name'] = $subUser->seller_name;
                        $userData['sub_user']['company_name'] = $subUser->company_name;
                        $userData['sub_user']['created_at'] = $subUser->created_at;
                        $userData['sub_user']['updated_at'] = $subUser->updated_at;
                        $userData['sub_user']['auth_token'] = $jwtTokenSub;
                        $userData['sub_user']['login_source'] = 'switch_user'; // User came from switch user
                    }
                }
                $data = ['auth_token' => $jwtToken,
                    'user_data' => $userData,
                    'serverCredential' => null, //$serverData,
                    'rdsCredential' => null, //$rdsData,
                  
                    ];
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on switch user', null, null, $e);
            $this->logHelperObj->adminSystemLog($id, 'Something went wrong on switch user', "Error", $e->getCode(), $e);

        }
        return $result;
    }

    public function actionCheckEmail()
    {
        try {
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $email = isset($post['email']) ? $post['email'] : null;
                $checkUserEmail = User::find()->andWhere(['email' => $email])
                    ->andWhere(['deleted_at' => null])->one();
                if(!empty($checkUserEmail)) {
                    $message = "This email is already exists.";
                    $data['is_email'] = false;
                } else {
                    $message = "This email not exists.";
                    $data['is_email'] = true;
                }
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, $message, $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch(\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on user email check', null, null, $e);
        }
        return $result;
    }

    public function actionStore()
    {
        try {
            $post = Yii::$app->request->post();
            if (!empty($post)) {
                $sellerIds = (!empty($post['seller_id'])) ? explode(',', $post['seller_id']) : [];
                $checkEmail = User::find()->andWhere(['email' => $post['email']])
                    ->andWhere(['deleted_at' => null])->asArray()->one();
                if(!empty($checkEmail)) {
                    return ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Email address already exists.');
                }
                $model = new User();
                $model->load(['User' => $post]);
                $model->password = md5($model->password);
                $model->rds_credential_id = 1;
                $model->server_credential_id = 1;
                $model->status = 1;
                $model->email_verify = 1;
                if(empty($model->user_type)) {
                    $model->user_type = User::ROLE_USER;
                }
                $imageName = null;
                if(!empty($_FILES['photo']['tmp_name'])) {
                    $model->user_photo = UploadedFile::getInstanceByName('photo');
                    if($imageName = $model->saveUserImage()) {
                        $model->photo = $imageName;
                    }
                }
                if ($model->validate()) {
                    if ($model->save(false)) {
                        $dbHelperObj = new DbHelper();
                        $userDb = $dbHelperObj->createUserDb($model);
                        if ($userDb) {
                            $model->db_name = $userDb;
                            User::updateAll(['db_name' => $userDb], ['id' => $model->id]);
                            sleep(5);
                        }
                        $model->password = null;
                        $model->db_name = null;
                        $this->addAgencySellerMapping($model->id, $sellerIds, 0);
                        $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Added', $model->getAttributes());
                    } else {
                        $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'User did not Add');
                    }
                } else {
                    $result = ApiResponse::getJson(ApiResponse::VALIDATION_ERROR, false, 'Data Validation Errors', $model->errors);
                }

            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on add user', null, null, $e);
        }
        return $result;

    }

    protected function addAgencySellerMapping($userId, $sellerIds = [], $isUpdated = 0)
    {
        if(!empty($sellerIds)) {
            if($isUpdated) {
                AgencySellerMapping::deleteAll(['agency_id' => $userId]);
            }
            foreach ($sellerIds as $sellerId) {
                $model = new AgencySellerMapping();
                $model->agency_id = $userId;
                $model->seller_id = $sellerId;
                $model->created_at = time();
                $model->updated_at = time();
                $model->save(false);
            }
        }
    }

    public function actionUpdate($id)
    {
        try {
            $post = Yii::$app->request->post();
            if (!empty($post)) {
                $sellerIds = (!empty($post['seller_id'])) ? explode(',', $post['seller_id']) : [];
                if (($model = User::findOne($id)) !== null) {
                    $userObj = new User();
                    $oldImageUrl = $userObj->getUserImage($model);
                    $model->load(['User' => $post]);
                    $model->user_photo = UploadedFile::getInstanceByName('photo');
                    if(!empty(!empty($model->user_photo))) {
                        if($imageName = $model->saveUserImage()) {
                            if(file_exists(Yii::getAlias('@webroot').$oldImageUrl)) {
                                unlink(Yii::getAlias('@webroot').$oldImageUrl);
                            }
                            $model->photo = $imageName;
                        }
                    }
                    if ($model->validate()) {
                        if ($model->save(false)) {
                            $model->password = null;
                            $model->db_name = null;
                            $this->addAgencySellerMapping($model->id, $sellerIds, 1);
                            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Updated', $model->getAttributes());
                        } else {
                            $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'User did not Update');
                        }
                    } else {
                        $result = ApiResponse::getJson(ApiResponse::VALIDATION_ERROR, false, 'Data Validation Errors', $model->errors);
                    }
                } else {
                    $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
                }

            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }

        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on update user', null, null, $e);
        }
        return $result;
    }

    public function actionDelete($id)
    {
        try {
            if (($model = User::findOne($id)) !== null) {
                User::updateAll(['status' => 0, 'deleted_at' => time()], ['id' => $model->id]);
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'User Deleted.');
            } else {
                $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on delete user', null, null, $e);
        }
        return $result;
    }

    public function actionDefaultMarketplace()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            $json = file_get_contents('php://input');
            $post = Json::decode($json);
            if (!empty($post)) {
                $marketplaceId = isset($post['marketplace_id']) ? $post['marketplace_id'] : null;
                $userData = User::find()->andWhere(['id' => $user->id])->one();
                $userData->default_marketplace = $marketplaceId;
                $userData->save();
                $data['id'] = $userData->getAttribute('id');
                $data['default_marketplace'] = $userData->getAttribute('default_marketplace');
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, "Set default marketplace", $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::ERROR_CODE, false, 'Request Data is empty');
            }
        } catch(\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on user default marketplace', null, null, $e);
        }
        return $result;
    }

    /**
     * Get all sub user list
     * @return array
     */
    public function actionGetAllSubUser()
    {
        try {
            $user = \Yii::$app->params['loggedUserData']['user'];
            $params = Yii::$app->request->queryParams;
            $search = isset($params['search']) ? trim($params['search']) : null;
            $subUserMappingData = AgencySellerMapping::find()->andWhere(['agency_id' => $user->id])->asArray()->all();
            $sellerIds = ArrayHelper::getColumn($subUserMappingData, 'seller_id');
            $subUser = User::find()->select(['id', 'name', 'seller_name', 'user_type', 'email','contact_no',
                'pending_reports','created_at','updated_at'])
                ->andWhere(['id' => $sellerIds])
                ->andWhere(['deleted_at' => null])
                ->andFilterWhere([
                    'OR',
                    ['like', 'name', $search],
                    ['like', 'email', $search],
                ])
                ->asArray()->all();
            $data = $subUser;
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get sub user list', null, null, $e);
        }
        return $result;
    }

    /**
     * Switch sub user
     * @param $id
     * @return array
     */
    public function actionSwitchSubUser($id)
    {
        try {
            $params = Yii::$app->request->queryParams;
            if (($model = User::findOne($id)) !== null) {
                $parentUser = isset($params['parent_user_id']) ? $params['parent_user_id'] : 0;

                $parentModel = User::findOne($parentUser);
                $userData = $parentModel->getAttributes(null, ['password', 'password_reset_token', 'access_token', 'auth_key']);
                $jwtToken = \Yii::$app->jwtService->generateToken($parentModel->id);

                $userObj = new User();
                $userData['is_user_credential'] = 0;
                $userData['db_name'] = null;
                $photo = $userObj->getUserImage($parentModel);
                $userData['photo'] = $photo;
                $userData['amazon_advertising_client_id'] = null;
                $userData['amazon_advertising_client_secret'] = null;
                $userData['amazon_advertising_return_url'] = null;
                $userData['amazon_advertising_response'] = null;
                $userData['amazon_advertising_access_token'] = null;
                $userData['amazon_advertising_refresh_token'] = null;
                $userData['amazon_advertising_access_token_expiry'] = null;
                $userData['amazon_advertising_token_type'] = null;

                $jwtTokenSub = \Yii::$app->jwtService->generateToken($id);
                $userData['sub_user']['id'] = $model->id;
                $userData['sub_user']['name'] = $model->name;
                $userData['sub_user']['email'] = $model->email;
                $userData['sub_user']['seller_name'] = $model->seller_name;
                $userData['sub_user']['company_name'] = $model->company_name;
                $userData['sub_user']['created_at'] = $model->created_at;
                $userData['sub_user']['updated_at'] = $model->updated_at;
                $userData['sub_user']['auth_token'] = $jwtTokenSub;
                $checkUserCredential = $userObj->getUserCredentials($model->id);
                $userData['sub_user']['is_user_credential'] = $checkUserCredential;

                $data = ['auth_token' => $jwtToken,
                    'user_data' => $userData,
                    'serverCredential' => null, //$serverData,
                    'rdsCredential' => null, //$rdsData,
                ];
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
            } else {
                $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on switch sub user', null, null, $e);
            $this->logHelperObj->adminSystemLog($id, 'Something went wrong on switch sub user', "Error", $e->getCode(), $e);

        }
        return $result;
    }

    /**
     * Send client-invitation mail
     * @param $id
     * @return array
     */
    public function actionClientInvitationMail($id)
    {
        try {
            if (($model = User::findOne($id)) !== null) {
                $this->clientInvitationMail($model);
                $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Client invitation mail send successfully.', null);
            } else {
                $result = ApiResponse::getJson(ApiResponse::NOT_FOUND_CODE, false, 'User not found.');
            }
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on client invitation', null, null, $e);
        }
        return $result;
    }

    protected function clientInvitationMail($user)
    {
        if($user){
            $encrypt_method = "AES-256-CBC";
            $key = hash( 'sha256', PASSWORD_ENCRYPT_KEY );
            $iv = substr( hash( 'sha256', PASSWORD_ENCRYPT_IV ), 0, 16 );
            $token = openssl_encrypt($user->id, $encrypt_method, $key, 0, $iv );
            $emailBody['user_name'] = isset($user->name) ? $user->name : '';
            $emailBody['invitation_url'] = APP_URL.'/callback-ads?token='.$token;
            $this->mailHelperObj->sendMail($user, $user->email, FROM_EMAIL, 'Welcome to ESF Tool - Invitation!', $emailBody);
        }
    }

    /**
     * Get all seller list
     * @return array
     */
    public function actionGetAllSeller()
    {
        try {
            $sellerList = User::find()->select(['id', 'name', 'email'])
                ->andWhere(['deleted_at' => null])
                ->andWhere(['IN', 'user_type', [User::ROLE_SELLER, User::ROLE_ORGANIZATION]])
                ->asArray()->all();
            $data = $sellerList;
            $result = ApiResponse::getJson(ApiResponse::SUCCESS_CODE, true, 'Data Found.', $data);
        } catch (\Exception $e) {
            $result = ApiResponse::getJson($e->getCode(), false, 'Something went wrong on get all seller list', null, null, $e);
        }
        return $result;
    }

}
