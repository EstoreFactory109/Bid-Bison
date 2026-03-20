<?php

namespace app\models;


trait ModelBehavior
{
    /**
     * add created_at and updated_at/update updated_at timestamp,
     * also, add logged user id in created_by and updated_by fields
     * @inheritdoc
     */
    public function behaviors()
    {
        return [
            'timestamp' => [
                'class' => 'yii\behaviors\TimestampBehavior',
            ],
            /*'blameable' => [
                'class' =>  'yii\behaviors\BlameableBehavior',
            ],*/
        ];
    }
}