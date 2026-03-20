<?php

namespace app\modules\targeting;

/**
 * advertising module definition class
 */
class TargetingModule extends \yii\base\Module
{
    /**
     * {@inheritdoc}
     */
    public $controllerNamespace = 'app\modules\targeting\controllers';

    /**
     * {@inheritdoc}
     */
    public function init()
    {
        parent::init();
        if (\Yii::$app instanceof \yii\console\Application) {
            $this->controllerNamespace = 'app\modules\targeting\commands';
        }
        // custom initialization code goes here
    }
}
