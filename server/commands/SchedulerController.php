<?php


namespace app\commands;


use app\components\DbHelper;
use app\components\LogHelper;
use app\components\MarketplaceHelper;
use app\models\AdminScheduler;
use app\models\User;
use app\models\UserDataScheduler;
use app\modules\report\commands\LogController;
use yii\console\Controller;
use yii\db\Connection;

class SchedulerController extends Controller
{
    public $logHelperObj, $dbHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionInsertSpSchedule($userId, $marketplaceId)
    {
        try {
            $user = User::findOne($userId);
            if ($user && $user->db_name) {
                $dbConnection = new Connection([
                    'dsn' => 'mysql:host=' . $user->rdsCredential->hostname . ';dbname=' . $user->db_name,
                    'username' => $user->rdsCredential->username,
                    'password' => $user->rdsCredential->password,
                    'charset' => 'utf8',
                ]);
                $dbConnection->open();

                $spSchedule = AdminScheduler::find()
                    ->andWhere(['status' => 1])
                    ->andWhere(['or',
                        ['=', 'event_process_type', 'SP_API'],
                        ['=', 'event_process_type', 'FINANCES_API']
                    ])->asArray()->all();
                $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                $marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                $region = isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null;
                $ignoreEventNameList = ['GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA', 'GET_FBA_REIMBURSEMENTS_DATA', 'Financial API', 'GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA'];
                foreach ($spSchedule as $schedule) {
                    $eventName = $schedule['event_name'];
                    $data = [
                        'event_process_type' => $schedule['event_process_type'],
                        'event_type' => $schedule['event_type'],
                        'event_name' => $schedule['event_name'],
                        'event_label' => $schedule['event_label'],
                        'previous_days' => $schedule['previous_days'],
                        'previous_status' => $schedule['previous_status'],
                        'update_daily_days' => $schedule['update_daily_days'],
                        'update_daily_status' => $schedule['update_daily_status'],
                        'daily_frequency' => $schedule['daily_frequency'],
                        'frequency_status' => $schedule['frequency_status'],
                        'daily_frequency_slots' => $schedule['daily_frequency_slots'],
                        'sync_process' => $schedule['sync_process'],
                        'is_dependent' => $schedule['is_dependent'],
                        'marketplace' => $marketplace,
                        'marketplace_id' => $marketplaceId,
                        'region' => $region,
                        'status' => $schedule['status'],
                        'created_at' => time(),
                        'updated_at' => time()
                    ];
                    $checkScheduler =  $dbConnection->createCommand("SELECT * FROM  user_data_scheduler where region ='{$region}' and event_name ='{$eventName}' ")->queryOne();
                    if(!empty($checkScheduler)){
                        $scheduleEventName = $checkScheduler['event_name'];
                        if (in_array($scheduleEventName, $ignoreEventNameList)){
                            continue;
                        }else{
                            $dbConnection->createCommand()->insert('user_data_scheduler', $data)->execute();
                        }
                    }else{
                        $dbConnection->createCommand()->insert('user_data_scheduler', $data)->execute();
                    }

                }
                $logControllerObj = new LogController($userId, 'create-system-log');
                $logControllerObj->actionInsertPreviousDaysLog($userId, $marketplaceId, $region);
                $dbConnection->close();
            }

        } catch (\Exception $e) {
            $this->logHelperObj->userSystemLog($user, 'User SP-API Schedule', "Error", $e->getCode(), $e);
            return false;
        }
    }

    public function actionInsertAdSchedule($userId, $marketplaceId)
    {
        try {
            $user = User::findOne($userId);
            if ($user && $user->db_name) {
                $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();
                $adSchedule = AdminScheduler::find()
                    ->andWhere(['status' => 1])
                    ->andWhere(['event_process_type' => 'ADVERTISING_API'])
                    ->asArray()->all();
                $marketplaceData = MarketplaceHelper::getMarketplaceList($marketplaceId);
                $marketplace = isset($marketplaceData['name']) ? $marketplaceData['name'] : null;
                $region = isset($marketplaceData['region_name']) ? $marketplaceData['region_name'] : null;
                foreach ($adSchedule as $schedule) {
                    $data = [
                        'event_process_type' => $schedule['event_process_type'],
                        'event_type' => $schedule['event_type'],
                        'event_name' => $schedule['event_name'],
                        'event_label' => $schedule['event_label'],
                        'previous_days' => $schedule['previous_days'],
                        'previous_status' => $schedule['previous_status'],
                        'update_daily_days' => $schedule['update_daily_days'],
                        'update_daily_status' => $schedule['update_daily_status'],
                        'daily_frequency' => $schedule['daily_frequency'],
                        'frequency_status' => $schedule['frequency_status'],
                        'daily_frequency_slots' => $schedule['daily_frequency_slots'],
                        'sync_process' => $schedule['sync_process'],
                        'is_dependent' => $schedule['is_dependent'],
                        'marketplace' => $marketplace,
                        'marketplace_id' => $marketplaceId,
                        'region' => $region,
                        'status' => $schedule['status'],
                        'created_at' => time(),
                        'updated_at' => time()
                    ];
                    $dbConnection->createCommand()->insert('user_data_scheduler', $data)->execute();

                }
                $adControllerObj = new \app\modules\advertising\commands\LogController($userId, 'create-advertising-log');
                $adControllerObj->actionCreateAdvertisingLog($userId, $marketplaceId);
                $dbConnection->close();
            }

        } catch (\Exception $e) {
            $this->logHelperObj->userSystemLog($user, 'User AD-API Schedule', "Error", $e->getCode(), $e);
            return false;
        }
    }

}