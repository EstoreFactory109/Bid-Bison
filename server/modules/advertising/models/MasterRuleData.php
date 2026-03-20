<?php

namespace app\modules\advertising\models;

use app\models\DbConnection;
use app\models\ModelBehavior;
use Yii;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * This is the model class for table "master_rule_data".
 *
 * @property int $id
 * @property string|null $name
 * @property string|null $campaign_list
 * @property string|null $asin_included
 * @property string|null $rule_type
 * @property string|null $rule_status
 * @property int|null $next_execution_time
 * @property int|null $previous_execution_time
 * @property string|null $marketplace_name
 * @property string|null $marketplace_id
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class MasterRuleData extends \yii\db\ActiveRecord
{
    use DbConnection, ModelBehavior;

    public $sub_rule_list, $rule_name;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'master_rule_data';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['name', 'rule_status', 'marketplace_id'], 'required'],
            [['next_execution_time', 'previous_execution_time', 'created_at', 'updated_at', 'status','schedule_day'], 'integer'],
            [['name'], 'string', 'max' => 100],
            [['name'], 'unique'],
            [['asin_included', 'sub_rule_list', 'rule_name', 'description','schedule_week_days'], 'safe'],
            [['rule_type', 'rule_status', 'marketplace_name'], 'string', 'max' => 50],
            [['marketplace_id','rule_mode','schedule_type'], 'string', 'max' => 30],
            [['schedule_day_name'], 'string', 'max' => 10],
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
            'campaign_list' => 'Campaign List',
            'rule_type' => 'Rule Type',
            'rule_status' => 'Rule Status',
            'next_execution_time' => 'Next Execution Time',
            'previous_execution_time' => 'Previous Execution Time',
            'marketplace_name' => 'Marketplace Name',
            'marketplace_id' => 'Marketplace ID',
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
     * get sub rule list via relation
     * @return \yii\db\ActiveQuery
     */
    public function getSubRuleList()
    {
        return $this->hasMany(RuleManagement::class, ['master_rule_id' => 'id', 'rule_type' => 'rule_type']);
    }

    /**
     * get budget rule type rule list
     * @param MasterRuleDataSearch $searchModel
     * @return RuleManagement[]|array|\yii\db\ActiveRecord[]
     */
    public function getBudgetTypeRuleList($searchModel)
    {
        $ruleName = ($searchModel->name) ? $searchModel->name : null;
        $ruleType = ($searchModel->rule_type) ? $searchModel->rule_type : null;
        $ruleStatus = ($searchModel->rule_status) ? $searchModel->rule_status : null;
        $marketplaceId = ($searchModel->marketplace_id) ? $searchModel->marketplace_id : null;

        return RuleManagement::find()
            ->andWhere(['rule_type' => BUDGET_RULE_TYPE])
            ->andFilterWhere(['rule_name' => $ruleName])
            ->andFilterWhere(['rule_type' => $ruleType])
            ->andFilterWhere(['rule_status' => $ruleStatus])
            ->andFilterWhere(['marketplace_id' => $marketplaceId])
            ->asArray()->all();
    }
}
