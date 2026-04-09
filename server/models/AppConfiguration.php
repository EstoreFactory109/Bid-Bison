<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "app_configuration".
 *
 * @property int $id
 * @property string|null $app_type
 * @property string|null $app_developer_id
 * @property string|null $lwa_client_id
 * @property string|null $lwa_client_secret
 * @property string|null $lwa_return_url
 * @property string|null $lwa_arn
 * @property string|null $aws_access_key
 * @property string|null $aws_secret_key
 * @property string|null $aws_iam_access_key
 * @property string|null $aws_iam_secret_key
 * @property string|null $aws_region
 * @property string|null $advertising_client_id
 * @property string|null $advertising_client_secret
 * @property string|null $advertising_return_url
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AppConfiguration extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'app_configuration';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['created_at', 'updated_at'], 'integer'],
            [['app_type', 'app_developer_id', 'lwa_client_id', 'lwa_client_secret', 'lwa_return_url', 'lwa_arn', 'aws_access_key', 'aws_secret_key', 'aws_iam_access_key', 'aws_iam_secret_key', 'aws_region', 'advertising_client_id', 'advertising_client_secret', 'advertising_return_url'], 'string', 'max' => 255],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'app_type' => 'App Type',
            'app_developer_id' => 'App Developer ID',
            'lwa_client_id' => 'Lwa Client ID',
            'lwa_client_secret' => 'Lwa Client Secret',
            'lwa_return_url' => 'Lwa Return Url',
            'lwa_arn' => 'Lwa Arn',
            'aws_access_key' => 'Aws Access Key',
            'aws_secret_key' => 'Aws Secret Key',
            'aws_iam_access_key' => 'Aws Iam Access Key',
            'aws_iam_secret_key' => 'Aws Iam Secret Key',
            'aws_region' => 'Aws Region',
            'advertising_client_id' => 'Advertising Client ID',
            'advertising_client_secret' => 'Advertising Client Secret',
            'advertising_return_url' => 'Advertising Return Url',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
