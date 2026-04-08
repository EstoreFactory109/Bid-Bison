<?php

namespace app\commands;

use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\components\SpApiHelper;
use app\models\RdsCredentials;
use app\models\User;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\Json;

class DbController extends Controller
{

    public $logHelperObj, $dbHelperObj, $climateObj;

    public function __construct($id, $module, $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->climateObj = new ClimateHelper();
        parent::__construct($id, $module, $config);
    }

    public function actionRunUserMigration($userId, $dbName)
    {
        try {
            $user = User::findOne($userId);
            $rdsCreds = RdsCredentials::findOne($user->rds_credential_id);
            // Keep current application
            $oldApp = \Yii::$app;
            // Load Console Application config
            $config = require \Yii::getAlias('@app') . '/config/migrate-console.php';
            // Set Dynamic DB Component
            $config['components']['migrate-db'] = [
                'class' => 'yii\db\Connection',
                'dsn' => 'mysql:host=' . $rdsCreds->hostname . ';dbname=' . $dbName,
                'username' => $rdsCreds->username,
                'password' => $rdsCreds->password,
                'charset' => 'utf8',
            ];
            // Initiate Temporary Console Application
            new \yii\console\Application($config);
            // Run Migrate Action
            \Yii::$app->runAction('migrate', ['migrationPath' => '@app/migrations/user_migrations', 'interactive' => false, 'db' => 'migrate-db']);
            \Yii::$app->runAction('migrate', ['migrationPath' => '@app/migrations/user_migrations/advertising', 'interactive' => false, 'db' => 'migrate-db']);

            // Revert Application
            \Yii::$app = $oldApp;
            // Clean Run Action Response
            if (ob_get_level() > 0) ob_get_clean();
            // Mark migration as completed
            User::updateAll(['migration_status' => 1], ['id' => $userId]);
            return true;
        } catch (\Exception $e) {
            // Revert Application on failure too
            if (isset($oldApp)) {
                \Yii::$app = $oldApp;
                if (ob_get_level() > 0) ob_get_clean();
            }
            // Mark migration as failed
            User::updateAll(['migration_status' => 2], ['id' => $userId]);
            $this->logHelperObj->adminSystemLog($userId, 'Run User Migration', "Error", $e->getCode(), $e);
            return false;
        }
    }

    public function actionRunQuery($id =null){

        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['user_type' => User::ROLE_USER])
            //->andWhere(['>', 'id', '7'])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $sql = "ALTER TABLE `all_campaign_list` ADD `action_value` VARCHAR(100) NULL DEFAULT NULL AFTER `action`;";
                $dbConnection->createCommand($sql)->execute();
                $message = "user " . $user->name.' id '.$user->id;
                $this->climateObj->climate()->green($message);
                sleep(3);
            } catch (\Exception $e) {
                print_r($e->getMessage());die;
                $cronName = "Something went wrong while add column: " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                //$this->logHelperObj->userSystemLog($user, 'DB Operations', 'Run query', $e->getCode(), $e);
            }
        }
    }

    public function actionUpdateCredentials($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['user_type' => User::ROLE_USER])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $sql = "select * from  user_credentials where credential_type = 'SP-API'";
                $userCredentials =  $dbConnection->createCommand($sql)->queryAll();
                if(!empty($userCredentials)) {
                    foreach ($userCredentials as $credential) {

                      /*  $credentialsDetails = json_decode($credential['credential_details'], 1);
                        $updateCredentials = [
                           // 'access_token' => $credentialsDetails['access_token'],
                            'refresh_token' => $credentialsDetails['refresh_token'],
                            'seller_name' => $credentialsDetails['seller_name'],
                            'client_id' => $credentialsDetails['client_id'],
                            'client_secret' => $credentialsDetails['client_secret'],
                            'access_key' => 'AKIARL3NGD5Q56H4BK5R',
                            'secret_key' => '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',
                            'role_arn' => 'arn:aws:iam::094181400417:role/C4_SPRole',
                            'selling_partner_id' => $credentialsDetails['selling_partner_id'],
                            'region' => $credentialsDetails['region'],
                        ];*/
                        $marketplaceId = $credential['marketplace_id'];
                        $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                        $region =$marketplaceData['region_name'];
                        $credentialId = $credential['id'];
                        $updatedData = ['region' => $region, 'updated_at' => time()];
                        $dbConnection->createCommand()->update('user_credentials', $updatedData, ['id' => $credentialId])->execute();
                    }
                }


                $message = "update return report data table of return_date_utc " . $user->name;
                $this->climateObj->climate()->green($message);
                sleep(1);
                //  }
            } catch (\Exception $e) {
                $cronName = "Something went update user credentials of sp-api reports " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'DB Operations', 'Run query', $e->getCode(), $e);
            }

        }
    }

    public function actionUpdateScheduler($id = null)
    {

        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['user_type' => User::ROLE_USER])
            ->all();
        foreach ($userData as $user) {
            try {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $sql = "select * from  user_data_scheduler where event_process_type in ('SP_API', 'FINANCES_API')";
                $userDataScheduler =  $dbConnection->createCommand($sql)->queryAll();
                if(!empty($userDataScheduler)) {
                    foreach ($userDataScheduler as $scheduler) {
                        $marketplaceId = $scheduler['marketplace_id'];
                        $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                        $region =$marketplaceData['region_name'];
                        $schedulerId = $scheduler['id'];
                        $updatedData = ['region' => $region, 'updated_at' => time()];
                        $dbConnection->createCommand()->update('user_data_scheduler', $updatedData, ['id' => $schedulerId])->execute();
                    }
                }
                $message = "update user data scheduler of user " . $user->name;
                $this->climateObj->climate()->green($message);
                sleep(1);

            } catch (\Exception $e) {
                $cronName = "Something went update user credentials of sp-api reports " . $e->getMessage();
                $this->climateObj->climate()->red($cronName);
                $this->logHelperObj->userSystemLog($user, 'DB Operations', 'Run query', $e->getCode(), $e);
            }

        }
    }

}