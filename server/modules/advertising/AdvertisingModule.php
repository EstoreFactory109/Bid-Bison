<?php

namespace app\modules\advertising;

/**
 * advertising module definition class
 */
class AdvertisingModule extends \yii\base\Module
{
    /**
     * {@inheritdoc}
     */
    public $controllerNamespace = 'app\modules\advertising\controllers';

    /**
     * {@inheritdoc}
     */
    public function init()
    {
        parent::init();
        if (\Yii::$app instanceof \yii\console\Application) {
            $this->controllerNamespace = 'app\modules\advertising\commands';
        }
        // custom initialization code goes here
    }
}
