<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use app\models\ModelBehavior;
use Yii;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * This is the model class for table "rule_management".
 *
 * @property int $id
 * @property int $master_rule_id
 * @property string|null $rule_name
 * @property string|null $rule_type
 * @property string|null $campaign_list
 * @property string|null $asin_included
 * @property string|null $criteria
 * @property string|null $bid_change_type
 * @property float|null $bid_value
 * @property string|null $bid_value_type
 * @property float|null $min_bid
 * @property float|null $max_bid
 * @property float|null $max_afford_bid
 * @property string|null $frequency
 * @property string|null $move_from_negative_targeting
 * @property string|null $move_to_negative_targeting_type
 * @property string|null $move_to_negative_targeting_name
 * @property string|null $move_to_negative_targeting_ids
 * @property string|null $time_periods
 * @property string|null $exclude_campaigns
 * @property string|null $budget_rule_type
 * @property string|null $budget_date_range
 * @property string|null $budget_recommended_events
 * @property string|null $recurrence
 * @property string|null $performance_metric
 * @property float|null $increase_by_percentage
 * @property float|null $increased_budget_amount
 * @property string|null $rule_status
 * @property int|null $next_execution_time
 * @property int|null $previous_execution_time
 * @property string|null $marketplace_name
 * @property string|null $marketplace_id
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class RuleManagement extends \yii\db\ActiveRecord
{
    use DbConnection;
    use ModelBehavior;

    const RULE_TYPE_BID = "bid";
    const RULE_TYPE_SEARCH_TERM = "search_term";
    const RULE_TYPE_BUDGET = "budget";

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'rule_management';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['rule_name'], 'required'],
            //[['rule_name'], 'unique'],
            [
                ['criteria', 'frequency', 'bid_change_type', 'time_periods', 'exclude_campaigns'], 'required',
                'when' => function($model) {
                    return $model->rule_type == self::RULE_TYPE_BID;
                },
                'on' => 'create'
            ],
            [
                ['criteria', 'frequency', 'move_from_negative_targeting', 'move_to_negative_targeting_ids', 'time_periods', 'exclude_campaigns'], 'required',
                'when' => function($model) {
                    return $model->rule_type == self::RULE_TYPE_SEARCH_TERM;
                },
                'on' => 'create'
            ],
            [
                ['budget_rule_type', 'budget_date_range', 'recurrence', 'increase_by_percentage'], 'required',
                'when' => function($model) {
                    return $model->rule_type == self::RULE_TYPE_BUDGET;
                },
                'on' => 'create'
            ],
            [['frequency', 'criteria', 'budget_date_range', 'move_to_negative_targeting_ids', 'budget_recommended_events', 'performance_metric', 'asin_included', 'time_periods', 'recurrence', 'exclude_campaigns', 'filtered_by'], 'safe'],
            [['bid_value', 'min_bid', 'max_bid', 'max_afford_bid', 'increase_by_percentage', 'increased_budget_amount'], 'number'],
            [['next_execution_time', 'previous_execution_time', 'created_at', 'updated_at', 'status', 'master_rule_id'], 'integer'],
            [['rule_name', 'marketplace_name', 'marketplace_id'], 'string', 'max' => 200],
            [['rule_type', 'move_from_negative_targeting', 'move_to_negative_targeting_type', 'move_to_negative_targeting_name', 'budget_rule_type',], 'string', 'max' => 100],
            [['bid_change_type', 'bid_value_type', 'rule_status'], 'string', 'max' => 50],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'rule_name' => 'Rule Name',
            'rule_type' => 'Rule Type',
            'campaign_list' => 'Campaign List',
            'asin_included' => 'ASIN Included',
            'criteria' => 'Criteria',
            'bid_change_type' => 'Bid Change Type',
            'bid_value' => 'Bid Value',
            'bid_value_type' => 'Bid Value Type',
            'min_bid' => 'Min Bid',
            'max_bid' => 'Max Bid',
            'max_afford_bid' => 'Max Afford Bid',
            'frequency' => 'Frequency',
            'move_from_negative_targeting' => 'Move From Negative Targeting',
            'move_to_negative_targeting_type' => 'Move To Negative Targeting Type',
            'move_to_negative_targeting_name' => 'Move To Negative Targeting Name',
            'move_to_negative_targeting_ids' => 'Move To Negative Targeting Ids',
            'time_periods' => 'Time Periods',
            'exclude_campaigns' => 'Exclude Campaigns',
            'budget_rule_type' => 'Budget Rule Type',
            'budget_date_range' => 'Budget Date Range',
            'budget_recommended_events' => 'Budget Recommended Events',
            'recurrence' => 'Recurrence',
            'performance_metric' => 'Performance Metric',
            'increase_by_percentage' => 'Increase By Percentage',
            'increased_budget_amount' => 'Increased Budget Amount',
            'rule_status' => 'Rule Status',
            'next_execution_time' => 'Next Execution Time',
            'previous_execution_time' => 'Previous Execution Time',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }

    /**
     * get ASIN list for campaigns
     * @param $campaignList
     * @param $dbName
     * @return array
     */
    public function getCampaignIncludedAsinList($campaignList, $dbName = null)
    {
        $campaignIdsArray = array_map('key', $campaignList);
        $campaignIds = array_values($campaignIdsArray);
        return SpAdvertisedProductReport::find()
            ->distinct()
            ->select(['advertised_asin'])
            ->andWhere(['campaign_id' => $campaignIds])
            ->asArray()
            ->column();
    }

    /**
     * get metrics list for filter dropdown
     * @return string[]
     */
    public function getRuleAttributeDropDownList()
    {
        return [
            'acos' => 'ACOS',
            'roas' => 'ROAS',
            'spends' => 'Spends',
            'sales' => 'Total Sales',
            'cpc' => 'CPC',
            'cvr' => 'Conversion Rate',
            'unit_ordered' => 'Orders',
            'clicks' => 'Clicks',
            'impressions' => 'Impressions',
            'ctr' => 'CTR',
            'ad_sales_percentage' => 'Ad Sales Percentage',
            'total_sales' => 'Total Sales',
            'total_orders' => 'Total Orders',
            'total_acos' => 'Total ACOS',
        ];
    }

    /**
     * get budget rule attribute list
     * @return string[]
     */
    public function getBudgetRuleAttributeDropDownList()
    {
        return [
            'acos' => 'ACOS',
            'roas' => 'ROAS',
            'cvr' => 'Conversion Rate',
            'ctr' => 'CTR',
        ];
    }

    /**
     * get operator list for rule creation dropdown
     * @return string[]
     */
    public function getRuleOperatorDropDownList()
    {
        return [
           // '+' => '+',
           // '-' => '-',
            '>=' => '>=',
            '<=' => '<=',
            '>' => '>',
            '<' => '<',
            '=' => '=',
            //'INCLUDES' => 'Contains',
            //'NOT_INCLUDES' => "Doesn't Contain",
        ];
    }

    /**
     * get budget rule operator list
     * @return string[]
     */
    public function getBudgetRuleOperatorDropDownList()
    {
        return [
            '>=' => 'Greater than or equal to',
            '>' => 'Greater than',
            '<=' => 'Less than or equal to',
            '<' => 'Less than',
        ];
    }

    /**
     * get budget rule type list
     * @return string[]
     */
    public function getBudgetRuleTypeList()
    {
        return [
            'SCHEDULE' => 'Schedule',
            'PERFORMANCE' => 'Performance'
        ];
    }

    /**
     * get rule type
     * @return string|string[]|null
     */
    public function getRuleType()
    {
        return $this->getRuleTypeList($this->rule_type);
    }

    /**
     * get rule type list
     * @param null $type
     * @return string|string[]|null
     */
    public static function getRuleTypeList($type = null)
    {
        $ruleTypeData = [
            'bid' => 'Bid Management',
            'search_term' => 'Search Term Management',
            'budget' => 'Budget Management'
        ];

        if ($ruleTypeData) {
            if(isset($ruleTypeData[$type])) {
                return $ruleTypeData[$type];
            } else {
                return null;
            }
        }
        return $ruleTypeData;
    }

    /**
     * get rule list
     * @return array
     */
    public static function getRuleList()
    {
        $ruleData = self::find()->asArray()->all();
        return array_column($ruleData, null, 'id');
    }

    public function afterFind()
    {
        parent::afterFind(); // TODO: Change the autogenerated stub

        if ($this->campaign_list)
            $this->campaign_list = Json::decode($this->campaign_list);

        if ($this->criteria)
            $this->criteria = Json::decode($this->criteria);

        if ($this->asin_included)
            $this->asin_included = Json::decode($this->asin_included);

        if ($this->recurrence)
            $this->recurrence = Json::decode($this->recurrence);

        if ($this->frequency)
            $this->frequency = Json::decode($this->frequency);

        if ($this->budget_date_range)
            $this->budget_date_range = Json::decode($this->budget_date_range);

        if ($this->time_periods)
            $this->time_periods = Json::decode($this->time_periods);

        if ($this->exclude_campaigns)
            $this->exclude_campaigns = Json::decode($this->exclude_campaigns);

        if ($this->move_to_negative_targeting_ids)
            $this->move_to_negative_targeting_ids = Json::decode($this->move_to_negative_targeting_ids);

        return true;
    }
}
