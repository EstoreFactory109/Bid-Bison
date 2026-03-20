<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "user_credentials".
 *
 * @property int $id
 * @property int|null $app_id
 * @property string|null $app_type
 * @property string|null $credential_type
 * @property string|null $credential_details
 * @property string|null $marketplace
 * @property string|null $marketplace_id
 * @property string|null $region
 * @property int|null $status
 * @property int|null $is_cogs_consider
 * @property int|null $is_order_wise_sync
 * @property int|null $is_connected
 * @property int|null $plan_expiry_date
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $deleted_at
 * @property int|null $deleted_by
 */
class UserCredentials extends \yii\db\ActiveRecord
{
    use DbConnection, ModelBehavior;

    const SP_API_TPYE = 'SP-API';
    const ADVERTISING_API_TYPE ='Advertising-API';
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'user_credentials';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['app_id', 'status', 'is_cogs_consider', 'created_at', 'updated_at', 'deleted_at', 'deleted_by', 'is_connected', 'is_order_wise_sync', 'plan_expiry_date'], 'integer'],
            [['credential_details'], 'string'],
            [['app_type', 'credential_type', 'marketplace', 'marketplace_id', 'region'], 'string', 'max' => 100],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'app_id' => 'App ID',
            'app_type' => 'App Type',
            'credential_type' => 'Credential Type',
            'credential_details' => 'Credential Details',
            'marketplace' => 'Marketplace',
            'marketplace_id' => 'Marketplace ID',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'deleted_at' => 'Deleted At',
            'deleted_by' => 'Deleted By',
        ];
    }
}
