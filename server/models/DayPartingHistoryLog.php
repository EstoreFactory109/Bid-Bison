<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "day_parting_history_logs".
 *
 * @property int $id
 * @property int|null $system_event_process_id
 * @property string|null $date
 * @property string|null $advertising_type
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $ad_group_id
 * @property string|null $ad_group_name
 * @property string|null $target_id
 * @property string|null $target_text
 * @property string|null $targeting_expression_type
 * @property string|null $targeting_expression_value
 * @property string|null $keyword_id
 * @property string|null $keyword_text
 * @property string|null $match_type e.g. EXACT, PHRASE, BROAD, OTHER
 * @property float|null $old_bid
 * @property float|null $new_bid
 * @property string|null $remark
 * @property string|null $marketplace_id
 * @property string|null $marketplace_name
 * @property string|null $profile_id
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class DayPartingHistoryLog extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'day_parting_history_logs';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['system_event_process_id', 'status', 'created_at', 'updated_at'], 'integer'],
            [['date'], 'safe'],
            [['old_bid', 'new_bid'], 'number'],
            [['remark'], 'string'],
            [['advertising_type', 'profile_id'], 'string', 'max' => 30],
            [['campaign_id', 'ad_group_id', 'target_id', 'targeting_expression_type', 'targeting_expression_value', 'keyword_id', 'match_type', 'marketplace_id', 'marketplace_name'], 'string', 'max' => 50],
            [['campaign_name', 'ad_group_name'], 'string', 'max' => 255],
            [['target_text', 'keyword_text'], 'string', 'max' => 200],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'system_event_process_id' => 'System Event Process ID',
            'date' => 'Date',
            'advertising_type' => 'Advertising Type',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'ad_group_id' => 'Ad Group ID',
            'ad_group_name' => 'Ad Group Name',
            'target_id' => 'Target ID',
            'target_text' => 'Target Text',
            'targeting_expression_type' => 'Targeting Expression Type',
            'targeting_expression_value' => 'Targeting Expression Value',
            'keyword_id' => 'Keyword ID',
            'keyword_text' => 'Keyword Text',
            'match_type' => 'Match Type',
            'old_bid' => 'Old Bid',
            'new_bid' => 'New Bid',
            'remark' => 'Remark',
            'marketplace_id' => 'Marketplace ID',
            'marketplace_name' => 'Marketplace Name',
            'profile_id' => 'Profile ID',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    public function getSystemEventProcess()
    {
        return $this->hasOne(SystemEventProcesses::class, ['id' => 'system_event_process_id']);
    }
}
