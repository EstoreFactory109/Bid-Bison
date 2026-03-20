<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "server_credentials".
 *
 * @property int $id
 * @property string $name
 * @property string|null $ip_address
 * @property string|null $public_ip_address
 * @property string|null $instance_type
 * @property string|null $platform
 * @property int|null $is_default
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $deleted_at
 * @property int|null $deleted_by
 *
 * @property Users[] $users
 */
class ServerCredentials extends \yii\db\ActiveRecord
{
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'server_credentials';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['name'], 'required'],
            [['is_default', 'created_at', 'updated_at', 'deleted_at', 'deleted_by'], 'integer'],
            [['name', 'ip_address', 'public_ip_address', 'instance_type', 'platform'], 'string', 'max' => 255],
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
            'ip_address' => 'Ip Address',
            'public_ip_address' => 'Public Ip Address',
            'instance_type' => 'Instance Type',
            'platform' => 'Platform',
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
        return $this->hasMany(Users::className(), ['server_credential_id' => 'id']);
    }
}
