<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "adv_rule_execution_logs".
 *
 * @property int $id
 * @property string|null $date
 * @property string|null $rule_name
 * @property int|null $rule_id
 * @property int|null $master_rule_id
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $ad_group_id
 * @property string|null $ad_group_name
 * @property string|null $target_id
 * @property string|null $keyword_id
 * @property string|null $keyword_text
 * @property string|null $message
 * @property string|null $remark
 * @property string|null $marketplace_id
 * @property string|null $profile_id
 * @property string|null $marketplace_name
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class AdvRuleExecutionLogs extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'adv_rule_execution_logs';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['date'], 'safe'],
            [['rule_id', 'master_rule_id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['message', 'remark'], 'string'],
            [['rule_name', 'campaign_id', 'ad_group_id', 'target_id', 'keyword_id', 'marketplace_id', 'marketplace_name'], 'string', 'max' => 50],
            [['campaign_name', 'ad_group_name', 'keyword_text'], 'string', 'max' => 200],
            [['profile_id'], 'string', 'max' => 30],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'date' => 'Date',
            'rule_name' => 'Rule Name',
            'rule_id' => 'Rule ID',
            'master_rule_id' => 'Master Rule ID',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'ad_group_id' => 'Ad Group ID',
            'ad_group_name' => 'Ad Group Name',
            'target_id' => 'Target ID',
            'keyword_id' => 'Keyword ID',
            'keyword_text' => 'Keyword Text',
            'message' => 'Message',
            'remark' => 'Remark',
            'marketplace_id' => 'Marketplace ID',
            'profile_id' => 'Profile ID',
            'marketplace_name' => 'Marketplace Name',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
