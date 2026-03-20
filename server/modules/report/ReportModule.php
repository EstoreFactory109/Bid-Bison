<?php

namespace app\modules\report;

/**
 * report module definition class
 */
class ReportModule extends \yii\base\Module
{
    /**
     * {@inheritdoc}
     */
    public $controllerNamespace = 'app\modules\report\controllers';

    /**
     * {@inheritdoc}
     */
    public function init()
    {
        parent::init();
        if (\Yii::$app instanceof \yii\console\Application) {
            $this->controllerNamespace = 'app\modules\report\commands';
        }

        // custom initialization code goes here
    }
}
