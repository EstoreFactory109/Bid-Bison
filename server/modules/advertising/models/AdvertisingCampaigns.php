<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use Yii;
use yii\helpers\ArrayHelper;

/**
 * This is the model class for table "advertising_campaigns".
 *
 * @property int $id
 * @property string|null $advertising_type
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $start_date
 * @property string|null $end_date
 * @property string|null $targeting_type e.g. AUTO, MANUAL, OTHER
 * @property string|null $budget_type
 * @property float|null $budget_amount
 * @property string|null $budget_currency
 * @property int|null $top_of_search_placement
 * @property int|null $product_pages_placement
 * @property string|null $bidding_strategy_type
 * @property string|null $campaign_state e.g. ENABLED, PAUSED
 * @property string|null $portfolio_id
 * @property string|null $marketplace_id
 * @property string|null $marketplace_name
 * @property int|null $is_fully_created
 * @property int|null $status
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class AdvertisingCampaigns extends \yii\db\ActiveRecord
{
    use DbConnection;

    public $search_text;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'advertising_campaigns';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['campaign_name', 'start_date', 'targeting_type'], 'required'],
            [['start_date', 'end_date'], 'safe'],
            [['budget_amount', 'top_of_search_placement', 'product_pages_placement', 'rest_of_search_placement'], 'number'],
            [['daily_limit', 'is_fully_created', 'status', 'created_at', 'updated_at'], 'integer'],
            [['advertising_type', 'targeting_type'], 'string', 'max' => 50],
            [['campaign_name'], 'string', 'max' => 150],
            [['campaign_name'], 'unique'],
            [['campaign_id', 'bidding_strategy_type', 'marketplace_id', 'marketplace_name', 'brand_entity_id', 'goal', 'cost_type', 'smart_default'], 'string', 'max' => 100],
            [['budget_type'], 'string', 'max' => 30],
            [['budget_currency', 'campaign_state'], 'string', 'max' => 20],
            [['search_text', 'portfolio_id'], 'safe'],
            [['bidding'], 'string'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'advertising_type' => 'Advertising Type',
            'campaign_name' => 'Campaign Name',
            'campaign_id' => 'Campaign ID',
            'start_date' => 'Start Date',
            'end_date' => 'End Date',
            'targeting_type' => 'Targeting Type',
            'budget_type' => 'Budget Type',
            'budget_amount' => 'Budget Amount',
            'budget_currency' => 'Budget Currency',
            'top_of_search_placement' => 'Top Of Search Placement',
            'product_pages_placement' => 'Product Pages Placement',
            'bidding_strategy_type' => 'Bidding Strategy Type',
            'campaign_state' => 'Campaign State',
            'portfolio_id' => 'Portfolio ID',
            'is_fully_created' => 'Is Fully Created',
            'status' => 'Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }

    /**
     * get bidding placement list / label
     * @param null $type
     * @return string|string[]|null
     */
    public static function getBiddingPlacement($type = null)
    {
        $biddingPlacementTypes = [
            'PLACEMENT_TOP' => 'Top of search (first page)',
            'PLACEMENT_PRODUCT_PAGE' => 'Product pages',
        ];

        if ($type) {
            if (isset($biddingPlacementTypes[$type])) {
                return $biddingPlacementTypes[$type];
            }
            return null;
        }
        return $biddingPlacementTypes;
    }

    /**
     * get campaign states/status list
     * @return string[]
     */
    public static function getCampaignStates()
    {
        return [
            'ENABLED' => 'ENABLED',
            'PAUSED' => 'PAUSED',
            'INCOMPLETE' => 'INCOMPLETE'
        ];
    }

    /**
     * get bidding strategy list / label
     * @param null $type
     * @return string|string[]|null
     */
    public static function getBiddingStrategy($type = null)
    {
        $biddingStrategyTypes = [
            //'AUTO_FOR_SALES' => 'Dynamic bids - up and down',
            //'LEGACY_FOR_SALES' => 'Dynamic bids - down only',
            //'MANUAL' => 'Fixed bid',
            'AUTO_FOR_SALES' => 'AUTO_FOR_SALES',
            'LEGACY_FOR_SALES' => 'LEGACY_FOR_SALES',
            'MANUAL' => 'MANUAL',
           // 'RULE_BASED' => 'Rule based bidding',
        ];

        if ($type) {
            if (isset($biddingStrategyTypes[$type])) {
                return $biddingStrategyTypes[$type];
            }
            return null;
        }
        return $biddingStrategyTypes;
    }

    /**
     * Get targeting expression type label
     * @param null $type
     * @return string|string[]|null
     */
    public static function getTargetingExpressionTypeLabel($type = null)
    {
        $targetingExpressionTypes = [
            'CLOSE_MATCH' => 'Close Match',
            'LOOSE_MATCH' => 'Loose Match',
            'SUBSTITUTES' => 'Substitutes',
            'COMPLEMENTS' => 'Complements',
        ];

        if ($type) {
            if (isset($targetingExpressionTypes[$type])) {
                return $targetingExpressionTypes[$type];
            }
            return null;
        }
        return $targetingExpressionTypes;
    }

    /**
     * get adGroup List
     * @param null $campaignId
     * @return array
     */
    public static function getAdGroupList($campaignId = null)
    {
        try {
            $spAdGroupsData = SpTargetingReport::find()
                ->select(['ad_group_id', 'ad_group_name', 'campaign_id', 'campaign_name'])
                ->andFilterWhere(['campaign_id' => $campaignId])
                ->groupBy(['ad_group_id'])
                ->asArray()
                ->all();
            $sbAdGroupsData = SbAdGroupReport::find()
                ->select(['group_id AS ad_group_id', 'group_name AS ad_group_name', 'campaign_id', 'campaign_name'])
                ->andFilterWhere(['campaign_id' => $campaignId])
                ->groupBy(['group_id'])
                ->asArray()
                ->all();
            $sdAdGroupsData = SdAdGroupReport::find()
                ->select(['group_id AS ad_group_id', 'group_name AS ad_group_name', 'campaign_id', 'campaign_name'])
                ->andFilterWhere(['campaign_id' => $campaignId])
                ->groupBy(['group_id'])
                ->asArray()
                ->all();
            return ArrayHelper::merge($spAdGroupsData, $sbAdGroupsData, $sdAdGroupsData);
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * update view data after find
     */
    public function afterFind()
    {
        $this->bidding_strategy_type = $this->getBiddingStrategy($this->bidding_strategy_type);
        $this->campaign_state = (!$this->campaign_id) ? 'INCOMPLETE' : $this->campaign_state;
        parent::afterFind(); // TODO: Change the autogenerated stub
    }
}
