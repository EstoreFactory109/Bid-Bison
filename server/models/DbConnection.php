<?php

namespace app\models;

use app\components\DbHelper;

trait DbConnection
{
    private static $db = DB_NAME;
    private static $userData = null;

    public static function setDb($db, $userData = null)
    {
        self::$db = $db;
        self::$userData = $userData;
    }

    /**
     * @return object|\yii\db\Connection|null
     * @throws \yii\base\InvalidConfigException
     * @throws \yii\di\NotInstantiableException
     */
    public static function getDb()
    {
        $dbObj = new DbHelper();
        return $dbObj->getDynamicDbConnection(self::$db, self::$userData);
    }
}