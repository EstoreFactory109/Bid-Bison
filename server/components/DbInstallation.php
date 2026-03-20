<?php


namespace app\components;

use app\components\ConsoleRunner;
use app\components\LogHelper;
use yii\base\Component;
use Yii;

class DbInstallation extends Component
{
    public $consoleRunner, $logHelperObj;
    public function __construct($config = [])
    {
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        $this->logHelperObj = (new LogHelper());
        parent::__construct($config);
    }

    /**
     * check database connection and create database if any error is occurred to return error
     * @return $dbResults;
     */
    public function dbSetup($serverName, $username, $password, $dbName, $userId)
    {
        try {
            $conn = new \PDO("mysql:host=$serverName", $username, $password);
            $conn->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
            $conn->exec("CREATE DATABASE {$dbName} DEFAULT CHARACTER SET utf8 DEFAULT COLLATE utf8_general_ci") or die(print_r($conn->errorInfo(), true));
            $dbResults = ['status' => true, 'message' => Yii::t('app', 'Database setup successfully'), 'data' => $conn];
        }
        catch(\PDOException $e) {
            $dbResults = ['status' => false, 'message' => Yii::t('app', 'Error in database settings : ')." " . $e->getMessage(), 'data' => false];
            $this->logHelperObj->adminSystemLog($userId, 'Something went wrong on create database', "Error", $e->getCode(), $e);
        }
        return $dbResults;
    }


}