<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;

/**
 * This is the model class for table "adv_applied_rule_logs".
 *
 * @property int $id
 * @property string|null $date
 * @property string|null $rule_type
 * @property int|null $master_rule_id
 * @property int|null $rule_id
 * @property string|null $advertising_type
 * @property string|null $campaign_id
 * @property string|null $campaign_name
 * @property string|null $ad_group_id
 * @property string|null $ad_group_name
 * @property string|null $target_id
 * @property string|null $targeting_expression_type
 * @property string|null $targeting_expression_value
 * @property string|null $keyword_id
 * @property string|null $keyword_text
 * @property string|null $match_type e.g. EXACT, PHRASE, BROAD, OTHER
 * @property float|null $old_bid
 * @property float|null $new_bid
 * @property float|null $old_budget
 * @property float|null $new_budget
 * @property string|null $display_change_text
 * @property string|null $remark
 * @property string|null $marketplace_id
 * @property string|null $profile_id
 * @property string|null $marketplace_name
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AdvAppliedRuleLogs extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'adv_applied_rule_logs';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['date'], 'safe'],
            [['master_rule_id', 'rule_id', 'status', 'created_at', 'updated_at'], 'integer'],
            [['old_bid', 'new_bid', 'old_budget', 'new_budget'], 'number'],
            [['display_change_text', 'remark'], 'string'],
            [['rule_type', 'campaign_id', 'ad_group_id', 'target_id', 'targeting_expression_type', 'targeting_expression_value', 'keyword_id', 'match_type', 'marketplace_id', 'marketplace_name'], 'string', 'max' => 50],
            [['advertising_type', 'profile_id'], 'string', 'max' => 30],
            [['campaign_name', 'ad_group_name', 'keyword_text'], 'string', 'max' => 200],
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
            'rule_type' => 'Rule Type',
            'master_rule_id' => 'Master Rule ID',
            'rule_id' => 'Rule ID',
            'advertising_type' => 'Advertising Type',
            'campaign_id' => 'Campaign ID',
            'campaign_name' => 'Campaign Name',
            'ad_group_id' => 'Ad Group ID',
            'ad_group_name' => 'Ad Group Name',
            'target_id' => 'Target ID',
            'targeting_expression_type' => 'Targeting Expression Type',
            'targeting_expression_value' => 'Targeting Expression Value',
            'keyword_id' => 'Keyword ID',
            'keyword_text' => 'Keyword Text',
            'match_type' => 'Match Type',
            'old_bid' => 'Old Bid',
            'new_bid' => 'New Bid',
            'old_budget' => 'Old Budget',
            'new_budget' => 'New Budget',
            'display_change_text' => 'Display Change Text',
            'remark' => 'Remark',
            'marketplace_id' => 'Marketplace ID',
            'profile_id' => 'Profile ID',
            'marketplace_name' => 'Marketplace Name',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }


}
