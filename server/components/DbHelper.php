<?php
namespace app\components;

use app\models\Brand;
use app\models\RdsCredentials;
use app\models\Vendor;
use Yii;
use yii\base\Component;
use app\models\User;
use yii\base\InvalidConfigException;
use yii\base\InvalidValueException;
use yii\db\Connection;
use yii\db\Exception;

/**
 * Class DbHelper
 * @package app\components
 */
class DbHelper extends Component
{
    public $consoleRunner, $stringHelperObj;

    public function __construct($config = [])
    {
        $this->stringHelperObj = (new StringHelper());
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        parent::__construct($config);
    }

    /**
     * set user db connection and run application
     * @param $config
     * @param $configObj
     * @throws InvalidConfigException
     */
    public function setUserDbConnection($config, $configObj)
    {
        $configTemp = $this->userDbConnection($config); // establish user db connection
        if($configTemp) {
            (new yii\web\Application($configTemp))->run();
        } else {
            $configObj->run();
        }
    }

    /**
     * get logged user or particular user db connection
     * @param null $dbData user model object
     * @param bool $console
     * @return \yii\db\Connection
     */
    public function dbConnection($dbData = null, $console=false)
    {
        if(!$dbData) {
            if($console) {
                $dbName = DB_NAME;
            } else {
                $dbName = Yii::$app->user->identity->db_name;
            }
            $connection = new \yii\db\Connection([
                'dsn' => 'mysql:host='.DB_HOST.';port='.DB_PORT.';dbname='.$dbName,
                'username' => DB_USERNAME,
                'password' => DB_PASSWORD,
                'charset' => 'utf8',
            ]);
        } else {
            if(!isset($dbData->db_name)) {
                throw new InvalidValueException('You must pass user model data');
            }
            $dbName = $dbData->db_name;
            $connection = new \yii\db\Connection([
                'dsn' => 'mysql:host='.DB_HOST.';port='.DB_PORT.';dbname='.$dbName,
                'username' => DB_USERNAME,
                'password' => DB_PASSWORD,
                'charset' => 'utf8',
            ]);
        }
        return $connection;
    }

    /**
     * Dt: 2020-10-02
     * Establish user db connection
     * @param $config
     * @return bool
     * @author GAMITG
     */
    public function userDbConnection($config)
    {
        $userIdentity = Yii::$app->user->identity;
        if (!Yii::$app->user->isGuest && ($userIdentity->user_type == User::ROLE_USER ||  $userIdentity->user_type == User::ROLE_VA)) {
            $dsnDB = ($userIdentity->db_name) ? $userIdentity->db_name : DB_NAME;
            $rdsCredentials = RdsCredentials::findOne($userIdentity->rds_credential_id);
            if($dsnDB) {
                $config['components'] ['dbDynamic'] = [
                    'class' => 'yii\db\Connection',
                    'dsn' => 'mysql:host=' . $rdsCredentials->hostname . ';dbname=' . $dsnDB,
                    'username' => $rdsCredentials->username,
                    'password' => $rdsCredentials->password,
                    'charset' => 'utf8',
                ];
                Yii::$app->session->set('dynamicDB', true);
                return $config;
            }
        } else {
            Yii::$app->session->remove('dynamicDB'); // remove user db connection session
            if(isset($_SESSION['dynamicDB'])) {
                unset($_SESSION['dynamicDB']); // remove user db connection session
            }
        }
        return false;
    }

    /**
     * Dt: 2020-10-02
     * Get user dynamic db connection
     * @param null $dbName
     * @return object|\yii\db\Connection|null
     * @throws InvalidConfigException
     * @throws \yii\di\NotInstantiableException
     * @author GAMITG
     */
    public function getDynamicDbConnectionBKP($dbName=null)
    {
        if(!Yii::$app->request->isConsoleRequest) {
            if (!Yii::$app->user->isGuest && (Yii::$app->user->identity->user_type == User::ROLE_USER || Yii::$app->user->identity->user_type == User::ROLE_VA) && Yii::$app->session->get('dynamicDB')) {
                return \Yii::$app->get('dbDynamic');
            } else {
                return \Yii::$app->get('db');
            }
        }
        if($dbName && Yii::$app->request->isConsoleRequest) {
            $userData = User::findOne(['db_name' =>$dbName]);
            $rdsCredentials = RdsCredentials::findOne($userData->rds_credential_id);
            Yii::$container->set('userDb', [
                'class' => 'yii\db\Connection',
                'dsn' => 'mysql:host='.$rdsCredentials->hostname.';dbname='.$dbName,
                'username' => $rdsCredentials->username,
                'password' => $rdsCredentials->password,
                'charset' => 'utf8',
            ]);
            return Yii::$container->get('userDb');
        }
    }

    private static $_dynamicDbCache = [];

    public function getDynamicDbConnection($dbName, $userDataObj = null)
    {
        if (empty($dbName)) {
            return Yii::$app->db;
        }

        if (isset(self::$_dynamicDbCache[$dbName])) {
            return self::$_dynamicDbCache[$dbName];
        }

        Yii::$container->set(yii\db\Connection::class, [
            'dsn' => 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . $dbName,
            'username' => DB_USERNAME,
            'password' => DB_PASSWORD,
            'charset' => 'utf8',
            'attributes' => [
                \PDO::ATTR_TIMEOUT => 5,
            ],
        ]);
        $connection = Yii::$container->get(yii\db\Connection::class);
        self::$_dynamicDbCache[$dbName] = $connection;
        return $connection;
    }

    /**
     * Get DB Name of logged user
     * @return string
     */
    public function getDbName()
    {
        if(!Yii::$app->user->isGuest) {
            $identity = Yii::$app->user->identity;
            return ($identity->db_name) ? $identity->db_name : DB_NAME;
        }
        return DB_NAME;
    }

    /**
     * Check db is exist or not
     * @param $dbName
     * @return bool
     */
    public function checkDbExists($dbName)
    {
        try {
            $dbConnection = new \yii\db\Connection([
                'dsn' => 'mysql:host='.DB_HOST.';port='.DB_PORT.';dbname='.$dbName,
                'username' => DB_USERNAME,
                'password' => DB_PASSWORD,
                'charset' => 'utf8',
            ]);
            $dbConnection->open();
            $status = $dbConnection->createCommand("SHOW TABLES LIKE 'system_events_log';")->queryScalar();
            $dbConnection->close();
            if ($status) {
                return true;
            }
            return false;
        } catch (Exception $e) {
            return false;
        } catch (\Exception $e) {
            return false;
        }
    }

    /**
     * @param $tableName
     * @param \yii\db\Connection $db as config option of a database connection
     * @return bool table exists in schema
     * @throws InvalidConfigException
     */
    public function tableExists($tableName, $db)
    {
        if (!($db instanceof \yii\db\Connection))
            throw new InvalidConfigException();

        return in_array($tableName, $db->schema->getTableNames());
    }

    /**
     * create user db dynamically
     * @param $user \app\models\User
     * @return User|false|null
     * @throws \yii\base\Exception
     * @throws \yii\db\Exception
     */
    public function createUserDb($user)
    {
        try {
            $instModel = new DbInstallation();
            $dynaDbName = 'esf_db_' . $this->stringHelperObj->generateString(10) . '_' . $this->stringHelperObj->slugName($user->name);
            $rdsCredentials = RdsCredentials::findOne($user->rds_credential_id);
            $dbCheckResults = $instModel->dbSetup($rdsCredentials->hostname, $rdsCredentials->username, $rdsCredentials->password, $dynaDbName, $user->id);
            if ($dbCheckResults['status']) {
                $migrationResult = $this->runUserMigration($user, $dynaDbName, $rdsCredentials);
                if (!$migrationResult) {
                    Yii::error("User migration failed for user {$user->id}, db: {$dynaDbName}", __METHOD__);
                }
            }
            return $dynaDbName;
        } catch (\Exception $e) {
            Yii::error("createUserDb failed for user {$user->id}: " . $e->getMessage(), __METHOD__);
            return false;
        }
    }

    /**
     * Run user migrations in background with logging
     */
    private function runUserMigration($user, $dbName, $rdsCredentials)
    {
        // Migration is handled by the cron job (user-migration/run every 2 minutes)
        // which picks up users with migration_status != 1
        Yii::info("User {$user->id} DB {$dbName} created, migration will be picked up by cron", __METHOD__);
        return true;
    }

    public function getUserDBConnection($user)
    {
        try {
            if ($user && $user->db_name) {
                $rdsCreds = $user->rdsCredential;

                return new Connection([
                    'dsn' => 'mysql:host=' . $rdsCreds->hostname . ';dbname=' . $user->db_name,
                    'username' => $rdsCreds->username,
                    'password' => $rdsCreds->password,
                    'charset' => 'utf8',
                ]);
            } else {
                return new Connection([
                    'dsn' => 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME,
                    'username' => DB_USERNAME,
                    'password' => DB_PASSWORD,
                    'charset' => 'utf8',
                ]);
            }
        } catch (Exception $e) {
            print_r($e->getMessage());
        }


    }

}
?>
