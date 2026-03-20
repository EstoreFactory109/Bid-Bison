<?php
namespace app\components;

use app\models\SystemEventsLog;
use Yii;
use yii\base\Component;
use yii\db\Connection;


class LogHelper extends Component
{

    /**
     * save error logs for user or admin/system
     * @param null $eventName
     * @param null $eventType
     * @param null $errorCode
     * @param null $error
     * @throws \yii\db\Exception
     */
    public function errorLog($eventName = null, $eventType = null, $errorCode = null, $error = null)
    {
        $loggedUser = \Yii::$app->params['loggedUserData']['user'];
        if ($loggedUser) {
            $this->userSystemLog($loggedUser, $eventName, $eventType, $errorCode, $error);
        } else {
            $this->adminSystemLog(null, $eventName, $eventType, $errorCode, $error);
        }
    }

    public function adminSystemLog($userId=null, $eventName=null, $eventType=null, $errorCode=null, $error=null)
    {
        $error_message = $file = $line = "";
        if(!empty($error)) {
            $error_message = $error->getMessage();
            $file = $error->getFile();
            $line = $error->getLine();
            $type = 3;
        }
        $errorData = ($error_message) ? 'Error ===> '.print_r($error_message, true).PHP_EOL.',
                                    File ===> '.print_r($file, true).PHP_EOL.',
                                    Line ===> '.print_r($line, true).PHP_EOL.'
                                    Server ===> '.print_r($_SERVER, true).PHP_EOL.'
                                    Request ===> '.print_r($_REQUEST, true).PHP_EOL : null;
        $model = new SystemEventsLog();
        $model->user_id = $userId;
        $model->event_name = $eventName;
        $model->event_type = $eventType;
        $model->error_code = $errorCode;
        $model->error_message = $error_message;
        $model->error_data = $errorData;
        $model->ip_address = (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->remoteIP;
        $model->url = (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->getAbsoluteUrl();
        $model->created_at = time();
        $model->updated_at = time();
        if($model->save(false)) {
            return true;
        }
    }

    public function userSystemLog($user, $eventName=null, $eventType=null, $errorCode=null, $error=null)
    {
        if ($user->db_name) {
            $dbHelper = new DbHelper();
            $dbConnection = $dbHelper->getUserDBConnection($user);
            $dbConnection->open();
            $error_message = $file = $line = "";
            if (!empty($error)) {
                $error_message = $error->getMessage();
                $file = $error->getFile();
                $line = $error->getLine();
                $type = 3;
            }
            $data = [

                'event_name' => $eventName,
                'event_type' => $eventType,
                'error_code' => $errorCode,
                'error_message' => $error_message,
                'error_data' => ($error_message) ? 'Error ===> ' . print_r($error_message, true) . PHP_EOL . ',
                                    File ===> ' . print_r($file, true) . PHP_EOL . ',
                                    Line ===> ' . print_r($line, true) . PHP_EOL . '
                                    Server ===> ' . print_r($_SERVER, true) . PHP_EOL . '
                                    Request ===> ' . print_r($_REQUEST, true) . PHP_EOL : null,
                'ip_address' => (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->remoteIP,
                'url' => (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->getAbsoluteUrl(),
                'created_at' => time(),
                'updated_at' => time(),
            ];

            $dbConnection->createCommand()->insert('user_system_event_log', $data)->execute();
            $dbConnection->close();
        }


    }

    /**
     * @param null $message
     * @param null $type
     * @param null $userId
     * @param \Exception $error
     * @throws \yii\db\Exception
     */
    public function systemLog($message=null, $type=null, $userId=null, $error=null)
    {
        $error_message = $file = $line = "";
        if(!empty($error)) {
            $error_message = $error->getMessage();
            $file = $error->getFile();
            $line = $error->getLine();
            $type = 3;
        }
        $data = [
            'user_id'       => $userId,
            'event_name'       => $message,
            'url'           => (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->getAbsoluteUrl(),
            'error_message'    => $error_message,
            'error_data'          => ($error_message) ? 'Error ===> '.print_r($error_message, true).PHP_EOL.',
                                    File ===> '.print_r($file, true).PHP_EOL.',
                                    Line ===> '.print_r($line, true).PHP_EOL.'
                                    Server ===> '.print_r($_SERVER, true).PHP_EOL.'
                                    Request ===> '.print_r($_REQUEST, true).PHP_EOL : null,
            'ip_address'            => (Yii::$app->request->isConsoleRequest) ? 'console run' : Yii::$app->request->remoteIP,
            'event_type'          => $type,
            'created_at'        => time(),
            'updated_at'        => time(),
        ];

        Yii::$app->db->createCommand()->insert('system_events_log', $data)->execute();
    }

    /**
     * Create Rule Execution Logs
     * @param $user
     * @param null $ruleData
     * @param null $message
     * @param null $remark
     * @throws \yii\db\Exception
     */
    public function ruleExecutionLog($user, $ruleData = null, $message = null, $remark = null)
    {
        if ($user['db_name']) {
            $dbHelper = new DbHelper();
            $dbConnection = $dbHelper->getUserDBConnection($user);
            $dbConnection->open();
            $rule_name = (isset($ruleData['rule_name'])) ? $ruleData['rule_name'] : null;
            $rule_id = (isset($ruleData['rule_id'])) ? $ruleData['rule_id'] : null;
            $master_rule_id = (isset($ruleData['master_rule_id'])) ? $ruleData['master_rule_id'] : null;
            $campaign_id = (isset($ruleData['campaign_id'])) ? $ruleData['campaign_id'] : null;
            $ad_group_id = (isset($ruleData['ad_group_id'])) ? $ruleData['ad_group_id'] : null;
            $target_id = (isset($ruleData['target_id'])) ? $ruleData['target_id'] : null;
            $keyword_id = (isset($ruleData['keyword_id'])) ? $ruleData['keyword_id'] : null;
            $keyword_text = (isset($ruleData['keyword_text'])) ? $ruleData['keyword_text'] : null;
            $marketplace_id = (isset($ruleData['marketplace_id'])) ? $ruleData['marketplace_id'] : null;
            $marketplace_name = (isset($ruleData['marketplace_name'])) ? $ruleData['marketplace_name'] : null;
            $status = (isset($ruleData['status'])) ? $ruleData['status'] : 0;
            $data = [
                'date' => date('Y-m-d'),
                'rule_name' => $rule_name,
                'rule_id' => $rule_id,
                'master_rule_id' => $master_rule_id,
                'campaign_id' => $campaign_id,
                'ad_group_id' => $ad_group_id,
                'target_id' => $target_id,
                'keyword_id' => $keyword_id,
                'keyword_text' => $keyword_text,
                'message' => $message,
                'remark' => $remark,
                'marketplace_id' => $marketplace_id,
                'marketplace_name' => $marketplace_name,
                'status' => $status,
                'created_at' => time(),
                'updated_at' => time(),
            ];
            $dbConnection->createCommand()->insert('adv_rule_execution_logs', $data)->execute();
            $dbConnection->close();
        }
    }

}
?>
