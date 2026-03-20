<?php

namespace app\modules\productAnalytics;

/**
 * advertising module definition class
 */
class ProductAnalyticsModule extends \yii\base\Module
{
    /**
     * {@inheritdoc}
     */
    public $controllerNamespace = 'app\modules\productAnalytics\controllers';

    /**
     * {@inheritdoc}
     */
    public function init()
    {
        parent::init();
        if (\Yii::$app instanceof \yii\console\Application) {
            $this->controllerNamespace = 'app\modules\productAnalytics\commands';
        }
        // custom initialization code goes here
    }
}
