<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\RuleManagement;

/**
 * RuleManagementSearch represents the model behind the search form of `app\modules\advertising\models\RuleManagement`.
 */
class RuleManagementSearch extends RuleManagement
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'next_execution_time', 'previous_execution_time', 'created_at', 'updated_at', 'status'], 'integer'],
            [['rule_name', 'rule_type', 'campaign_list', 'criteria', 'bid_change_type', 'bid_value_type', 'frequency', 'move_from_negative_targeting', 'move_to_negative_targeting_type', 'move_to_negative_targeting_name', 'move_to_negative_targeting_ids', 'time_periods', 'exclude_campaigns', 'budget_rule_type', 'budget_date_range', 'budget_recommended_events', 'recurrence', 'performance_metric', 'rule_status'], 'safe'],
            [['bid_value', 'min_bid', 'max_bid', 'max_afford_bid', 'increase_by_percentage', 'increased_budget_amount'], 'number'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function scenarios()
    {
        // bypass scenarios() implementation in the parent class
        return Model::scenarios();
    }

    /**
     * Creates data provider instance with search query applied
     *
     * @param array $params
     *
     * @return ActiveDataProvider
     */
    public function search($params)
    {
        $query = RuleManagement::find();

        // add conditions that should always apply here

        $dataProvider = new ActiveDataProvider([
            'query' => $query,
            'sort' => [
                'defaultOrder' => [
                    'id' => SORT_DESC
                ]
            ]
        ]);

        $this->load($params);

        if (!$this->validate()) {
            // uncomment the following line if you do not want to return any records when validation fails
            // $query->where('0=1');
            return $dataProvider;
        }

        // grid filtering conditions
        $query->andFilterWhere([
            'id' => $this->id,
            'bid_value' => $this->bid_value,
            'min_bid' => $this->min_bid,
            'max_bid' => $this->max_bid,
            'max_afford_bid' => $this->max_afford_bid,
            'increase_by_percentage' => $this->increase_by_percentage,
            'increased_budget_amount' => $this->increased_budget_amount,
            'next_execution_time' => $this->next_execution_time,
            'previous_execution_time' => $this->previous_execution_time,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'rule_status' => $this->rule_status,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'rule_name', $this->rule_name])
            ->andFilterWhere(['like', 'rule_type', $this->rule_type])
            ->andFilterWhere(['like', 'campaign_list', $this->campaign_list])
            ->andFilterWhere(['like', 'criteria', $this->criteria])
            ->andFilterWhere(['like', 'bid_change_type', $this->bid_change_type])
            ->andFilterWhere(['like', 'bid_value_type', $this->bid_value_type])
            ->andFilterWhere(['like', 'frequency', $this->frequency])
            ->andFilterWhere(['like', 'move_from_negative_targeting', $this->move_from_negative_targeting])
            ->andFilterWhere(['like', 'move_to_negative_targeting_type', $this->move_to_negative_targeting_type])
            ->andFilterWhere(['like', 'move_to_negative_targeting_name', $this->move_to_negative_targeting_name])
            ->andFilterWhere(['like', 'move_to_negative_targeting_ids', $this->move_to_negative_targeting_ids])
            ->andFilterWhere(['like', 'time_periods', $this->time_periods])
            ->andFilterWhere(['like', 'exclude_campaigns', $this->exclude_campaigns])
            ->andFilterWhere(['like', 'budget_rule_type', $this->budget_rule_type])
            ->andFilterWhere(['like', 'budget_date_range', $this->budget_date_range])
            ->andFilterWhere(['like', 'budget_recommended_events', $this->budget_recommended_events])
            ->andFilterWhere(['like', 'recurrence', $this->recurrence])
            ->andFilterWhere(['like', 'performance_metric', $this->performance_metric]);
            //->andFilterWhere(['like', 'rule_status', $this->rule_status]);

        return $dataProvider;
    }
}
