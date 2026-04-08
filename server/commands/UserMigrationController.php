<?php


namespace app\commands;


use app\components\CommonHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\User;
use yii\console\Controller;

class UserMigrationController extends Controller
{

    public $logHelperObj, $commonHelperObj, $dbHelperObj;

    public function __construct($id, $module, array $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->commonHelperObj = (new CommonHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($id, $module, $config);
    }

    public function actionRun($id =null)
    {
        $userData = User::find()
            ->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->all();
        foreach ($userData as $user) {
            try{
                // Skip users whose migration is already completed
                if ($id === null && $user->migration_status == 1) {
                    continue;
                }

                $rdsCreds = $user->rdsCredential;
                $dbName = $user->db_name;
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

                // Revert application and mark migration as completed
                \Yii::$app = $oldApp;
                if (ob_get_level() > 0) ob_get_clean();
                User::updateAll(['migration_status' => 1], ['id' => $user->id]);

            }catch (\Exception $e) {
                if (isset($oldApp)) {
                    \Yii::$app = $oldApp;
                    if (ob_get_level() > 0) ob_get_clean();
                }
                User::updateAll(['migration_status' => 2], ['id' => $user->id]);
                $this->logHelperObj->adminSystemLog($user->id, 'Run User Migration', "Error", $e->getCode(), $e);
            }
        }
    }

}