<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "rds_credentials".
 *
 * @property int $id
 * @property string $name
 * @property string|null $size
 * @property string $hostname
 * @property string $username
 * @property string $password
 * @property int|null $is_default
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $deleted_at
 * @property int|null $deleted_by
 *
 * @property Users[] $users
 */
class RdsCredentials extends \yii\db\ActiveRecord
{
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'rds_credentials';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['name', 'hostname', 'username', 'password'], 'required'],
            [['is_default', 'created_at', 'updated_at', 'deleted_at', 'deleted_by'], 'integer'],
            [['name', 'size', 'hostname', 'username', 'password'], 'string', 'max' => 255],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'name' => 'Name',
            'size' => 'Size',
            'hostname' => 'Hostname',
            'username' => 'Username',
            'password' => 'Password',
            'is_default' => 'Is Default',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'deleted_at' => 'Deleted At',
            'deleted_by' => 'Deleted By',
        ];
    }

    /**
     * Gets query for [[Users]].
     *
     * @return \yii\db\ActiveQuery
     */
    public function getUsers()
    {
        return $this->hasMany(Users::className(), ['rds_credential_id' => 'id']);
    }
}
